import multer from 'multer';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../utils/ApiError.js';

export const menuImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
export const maxMenuImageBytes = 20 * 1024 * 1024;
export const maxMenuPdfBytes = 10 * 1024 * 1024;

const germanError = (message) => new ApiError(StatusCodes.BAD_REQUEST, message, { messageDe: message });
const wrongType = 'Bitte die Speisekarte als PDF oder Bild (JPG, PNG, WebP, AVIF) hochladen.';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxMenuImageBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf' || menuImageTypes.includes(file.mimetype)) cb(null, true);
    else cb(germanError(wrongType), false);
  }
});

/** Accepts exactly one `menu` file: a PDF up to 10 MB or an image up to 20 MB. */
const menuUpload = (req, res, next) => {
  upload.single('menu')(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(germanError('Die Speisekarte darf höchstens 10 MB (PDF) bzw. 20 MB (Bild) groß sein.'));
    }
    if (error.code === 'LIMIT_UNEXPECTED_FILE' || error.code === 'LIMIT_FILE_COUNT') {
      return next(germanError('Bitte genau eine Datei für die Speisekarte hochladen.'));
    }
    return next(error);
  });
};

export default menuUpload;
