import { StatusCodes } from 'http-status-codes';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import Restaurant from '../models/restaurant.model.js';
import Dish from '../models/dish.model.js';
import { assertOwnerOrAdmin, sendLegacy } from '../utils/legacyApi.js';
import { legacyRestaurant } from '../utils/legacySerializers.js';
import { deleteCloudinaryAsset, uploadMenuFile } from '../utils/cloudinaryUpload.js';
import { maxMenuPdfBytes } from '../middlewares/menuUpload.js';

const germanError = (statusCode, message) => new ApiError(statusCode, message, { messageDe: message });

const getManagedRestaurant = async (req) => {
  const restaurant = await Restaurant.findOne({ _id: req.params.id, status: { $ne: 'deleted' } }).populate('owner');
  if (!restaurant) throw new ApiError(StatusCodes.NOT_FOUND, 'Restaurant not found');
  assertOwnerOrAdmin(req.user, restaurant);
  return restaurant;
};

const respond = async (res, restaurant, message) => {
  const dishes = await Dish.find({ restaurant: restaurant._id, status: { $ne: 'deleted' } });
  sendLegacy(res, { restaurant: legacyRestaurant(restaurant, dishes) }, StatusCodes.OK, message);
};

// Removing the old file is best effort: the restaurant already points to the new one.
const removeStoredMenu = (menu) =>
  menu?.publicId ? deleteCloudinaryAsset(menu.publicId, menu.resourceType).catch(() => undefined) : undefined;

const isPdf = (file) =>
  file.mimetype === 'application/pdf' && file.buffer.subarray(0, 5).toString('latin1') === '%PDF-';

export const uploadRestaurantMenu = catchAsync(async (req, res) => {
  const restaurant = await getManagedRestaurant(req);
  const file = req.file;
  if (!file) throw germanError(StatusCodes.BAD_REQUEST, 'Bitte eine Datei für die Speisekarte auswählen.');
  const kind = file.mimetype === 'application/pdf' ? 'pdf' : 'image';
  if (kind === 'pdf' && !isPdf(file)) {
    throw germanError(StatusCodes.BAD_REQUEST, 'Die PDF-Datei ist ungültig.');
  }
  if (kind === 'pdf' && file.size > maxMenuPdfBytes) {
    throw germanError(StatusCodes.BAD_REQUEST, 'Die Speisekarte darf höchstens 10 MB (PDF) bzw. 20 MB (Bild) groß sein.');
  }

  const result = await uploadMenuFile(file.buffer, `restaurants/${restaurant._id}/menu`, kind);
  const previous = restaurant.menu?.toObject?.() ?? restaurant.menu;
  restaurant.menu = {
    url: result.secure_url,
    publicId: result.public_id,
    resourceType: kind === 'pdf' ? 'raw' : 'image',
    kind,
    bytes: result.bytes ?? file.size,
    uploadedAt: new Date()
  };
  await restaurant.save();
  await removeStoredMenu(previous);
  await respond(res, restaurant, 'Speisekarte hochgeladen');
});

export const deleteRestaurantMenu = catchAsync(async (req, res) => {
  const restaurant = await getManagedRestaurant(req);
  const previous = restaurant.menu?.toObject?.() ?? restaurant.menu;
  restaurant.menu = undefined;
  await restaurant.save();
  await removeStoredMenu(previous);
  await respond(res, restaurant, 'Speisekarte entfernt');
});
