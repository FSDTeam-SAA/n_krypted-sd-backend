import dotenv from 'dotenv';
import { v2 as cloudinary } from 'cloudinary';

// server.js calls dotenv.config() only after its imports have run, so load
// .env here; otherwise Cloudinary is configured with empty credentials.
// Tests set up their own environment.
if (process.env.NODE_ENV !== 'test') dotenv.config();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

export default cloudinary;
