import { StatusCodes } from 'http-status-codes';
import { getBilingualMessage } from '../utils/messages.js';

const globalErrorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || StatusCodes.INTERNAL_SERVER_ERROR;
  let message = err.message || 'Something went wrong';

  if (err.name === 'MulterError') {
    statusCode = StatusCodes.BAD_REQUEST;
    message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Each image must be 5 MB or smaller'
      : err.message;
  }

  if (err.http_code) {
    statusCode = err.http_code;
  }

  if (err.name === 'CastError') {
    statusCode = StatusCodes.BAD_REQUEST;
    message = `Invalid ${err.path}: ${err.value}`;
  }

  if (err.code === 11000) {
    statusCode = StatusCodes.CONFLICT;
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    message = `${field} already exists`;
  }

  if (err.name === 'ValidationError') {
    statusCode = StatusCodes.BAD_REQUEST;
    message = Object.values(err.errors).map((error) => error.message).join(', ');
  }

  const bilingualMessage = getBilingualMessage(message);

  res.status(statusCode).json({
    success: false,
    message: err.messageDe || bilingualMessage.de,
    messageEn: bilingualMessage.en,
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack })
  });
};

export default globalErrorHandler;
