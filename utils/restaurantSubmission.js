import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import ApiError from "./ApiError.js";
import {
  dishInput,
  parseJson,
  parseStringArray,
  uploadedImages,
} from "./legacyApi.js";
import { validCoordinate } from "./checkInLocation.js";
import { hasVisibleText } from "./content.js";

const categories = ["interior", "exterior", "other"];

export const maxSignatureDishes = 3;
const signatureOrderRequiredMessage =
  "Bitte eine Position (1 bis 3) für das Signature-Gericht angeben.";
// The message is already German, so it is sent to clients as-is.
const germanError = (statusCode, message) =>
  new ApiError(statusCode, message, { messageDe: message });
const isValidSignatureOrder = (value) =>
  Number.isInteger(value) && value >= 1 && value <= maxSignatureDishes;

const signatureSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1),
      description: z.string().trim().min(1).refine(hasVisibleText),
      price: z.coerce.number().finite().min(0),
      category: z.string().optional(),
      specialtyDescription: z.string().optional(),
      ingredients: z.array(z.string()).optional(),
      preparationProcess: z.string().optional(),
      tags: z.array(z.string()).optional(),
      leadImageIndex: z.number().int().min(0).optional(),
      imageIndexes: z.array(z.number().int().min(0)).min(1).max(4),
      signatureOrder: z.unknown().optional(),
    }),
  )
  .min(1)
  .max(maxSignatureDishes);

export const validateRestaurantLocation = (body) => {
  const location = parseJson(body.location, null);
  if (
    !location ||
    !validCoordinate(location.latitude, 90) ||
    !validCoordinate(location.longitude, 180)
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Bitte den Restaurantstandort auf der Karte bestätigen.",
    );
  }
};

export const prepareRestaurantSubmission = async (req, restaurantId) => {
  validateRestaurantLocation(req.body);
  const files = req.files || [];
  const count = Number(req.body.restaurantImageCount);
  const parsed = signatureSchema.safeParse(
    parseJson(req.body.signatureDishes, null),
  );
  if (!parsed.success) {
    throw germanError(
      StatusCodes.BAD_REQUEST,
      "Bitte 1 bis 3 Signature-Gerichte mit Beschreibung, Preis und jeweils 1 bis 4 Fotos hinzufügen.",
    );
  }
  const orders = parsed.data.map((dish) =>
    dish.signatureOrder === undefined || dish.signatureOrder === null || dish.signatureOrder === ""
      ? NaN
      : Number(dish.signatureOrder),
  );
  if (!orders.every(isValidSignatureOrder)) {
    throw germanError(StatusCodes.BAD_REQUEST, signatureOrderRequiredMessage);
  }
  if (new Set(orders).size !== orders.length) {
    throw germanError(
      StatusCodes.BAD_REQUEST,
      "Jede Position darf nur einem Signature-Gericht zugewiesen werden.",
    );
  }
  if (
    !Number.isInteger(count) ||
    count < 2 ||
    count > 10 ||
    count > files.length
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Bitte Restaurantfotos getrennt von Gerichtsfotos hochladen.",
    );
  }
  const photoCategories = parseJson(req.body.photoCategories, null);
  if (
    !Array.isArray(photoCategories) ||
    photoCategories.length !== count ||
    photoCategories.some((category) => !categories.includes(category)) ||
    !photoCategories.includes("interior") ||
    !photoCategories.includes("exterior") ||
    categories.some(
      (category) =>
        photoCategories.filter((item) => item === category).length > 4,
    ) ||
    parseStringArray(req.body.existingImages).length
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Bitte mindestens ein Innen- und Außenfoto hinzufügen (maximal 4 Fotos pro Bereich).",
    );
  }
  const indexes = parsed.data.flatMap((dish) => dish.imageIndexes);
  if (
    indexes.length !== files.length - count ||
    new Set(indexes).size !== indexes.length ||
    indexes.some((index) => index < count || index >= files.length)
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Bitte jedem Signature-Gericht eigene Fotos zuordnen.",
    );
  }
  validateLeadImageIndex(req.body.leadImageIndex, count);
  parsed.data.forEach((dish) =>
    validateLeadImageIndex(dish.leadImageIndex, dish.imageIndexes.length),
  );
  // Validate the complete submission before starting any uploads or DB writes.
  const images = await uploadedImages(files, `restaurants/${restaurantId}`);
  return {
    gallery: images
      .slice(0, count)
      .map((image, index) => ({ ...image, category: photoCategories[index] })),
    dishes: parsed.data.map((dish) => ({
      ...dishInput({ ...dish, isSignatureDish: true }),
      restaurant: restaurantId,
      images: dish.imageIndexes.map((index) => images[index]),
      leadImage:
        images[dish.imageIndexes[dish.leadImageIndex || 0]]?.secure_url || "",
      status: "active",
    })),
  };
};

export const categorizeRestaurantImages = (body, images) => {
  if (images.length > 10)
    throw new ApiError(400, "Maximal 10 Restaurantfotos.");
  if (body.photoCategories === undefined) return images;
  const values = parseJson(body.photoCategories, null);
  if (
    !Array.isArray(values) ||
    values.length !== images.length ||
    values.some((value) => !categories.includes(value)) ||
    categories.some(
      (category) => values.filter((value) => value === category).length > 4,
    )
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Ungültige Fotobereiche. Maximal 4 Fotos pro Bereich.",
    );
  }
  return images.map((image, index) => ({ ...image, category: values[index] }));
};

export const validateLeadImageIndex = (value, imageCount) => {
  if (value === undefined) return;
  const index = Number(value);
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    (imageCount > 0 ? index >= imageCount : index !== 0)
  )
    throw new ApiError(400, "Invalid lead image selection");
};

/**
 * Checks a signature dish's description, the 3-dish limit and its position.
 * When the position is taken and `swapFrom` (the dish's current position) is
 * given, returns the swap to make instead of failing: the occupant moves to
 * `swapFrom`. Apply it with `applySignatureSwap` after the dish is saved.
 */
export const validateSignatureDish = async (
  Dish,
  restaurantId,
  updates,
  dishId,
  { swapFrom } = {},
) => {
  if (!updates.isSignature) return;
  if (!hasVisibleText(updates.description)) {
    throw germanError(
      StatusCodes.BAD_REQUEST,
      "Bitte das Signature-Gericht beschreiben.",
    );
  }
  const filters = {
    restaurant: restaurantId,
    isSignature: true,
    status: { $ne: "deleted" },
  };
  if (dishId) filters._id = { $ne: dishId };
  if ((await Dish.countDocuments(filters)) >= maxSignatureDishes) {
    throw germanError(
      StatusCodes.BAD_REQUEST,
      "Maximal 3 Signature-Gerichte pro Restaurant.",
    );
  }
  const order = updates.signatureOrder;
  if (!isValidSignatureOrder(order)) {
    throw germanError(StatusCodes.BAD_REQUEST, signatureOrderRequiredMessage);
  }
  const occupant = await Dish.findOne({ ...filters, signatureOrder: order })
    .select("name")
    .lean();
  if (!occupant) return undefined;
  if (isValidSignatureOrder(swapFrom) && swapFrom !== order) {
    return { dishId: occupant._id, from: order, to: swapFrom };
  }
  throw germanError(
    StatusCodes.CONFLICT,
    `Position ${order} ist bereits durch „${occupant.name}“ belegt. Bitte zuerst die Position von „${occupant.name}“ ändern.`,
  );
};

/** The current position of a dish being edited, when the client asked to swap. */
export const signatureSwapSource = (dish, requested) =>
  (requested === true || requested === "true") &&
  dish?.isSignature &&
  isValidSignatureOrder(dish.signatureOrder)
    ? dish.signatureOrder
    : undefined;

/** Moves the occupant of a swapped position to the edited dish's old position. */
export const applySignatureSwap = async (Dish, swap) => {
  if (!swap) return;
  await Dish.updateOne(
    { _id: swap.dishId, signatureOrder: swap.from },
    { $set: { signatureOrder: swap.to } },
  );
};
