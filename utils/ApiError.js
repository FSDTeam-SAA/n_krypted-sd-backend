class ApiError extends Error {
  // `messageDe` is shown to clients as-is; without it the handler translates `message`
  // from a fixed English table and falls back to a generic text.
  constructor(statusCode, message, { messageDe } = {}) {
    super(message);
    this.statusCode = statusCode;
    this.messageDe = messageDe;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

export default ApiError;
