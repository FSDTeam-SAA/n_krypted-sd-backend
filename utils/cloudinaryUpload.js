import { Readable } from 'stream';
import cloudinary from '../config/cloudinary.js';

export const streamUpload = (buffer, folder = 'express-uploads') => {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { folder, resource_type: 'image', transformation: [{ width: folder.startsWith('users/') ? 512 : 1200, height: folder.startsWith('users/') ? 512 : 900, crop: 'fill', gravity: 'auto' }, { quality: 'auto', fetch_format: 'auto' }] },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );

    Readable.from(buffer).pipe(uploadStream);
  });
};

export const toImageAsset = (result) => ({
  public_id: result.public_id,
  secure_url: result.secure_url,
  width: result.width,
  height: result.height,
  format: result.format,
  bytes: result.bytes
});

export const deleteCloudinaryImage = (publicId) => {
  return cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
};

// Menus keep their full size and pages: images are only limited in size, and
// PDFs are stored as raw files (Cloudinary blocks PDF delivery as images by default).
export const uploadMenuFile = (buffer, folder, kind) => {
  const options = kind === 'pdf'
    ? { folder, resource_type: 'raw', public_id: `menu-${Date.now()}.pdf` }
    : { folder, resource_type: 'image', transformation: [{ width: 2400, height: 2400, crop: 'limit' }, { quality: 'auto' }] };
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(error);
      resolve(result);
    });
    Readable.from(buffer).pipe(uploadStream);
  });
};

export const deleteCloudinaryAsset = (publicId, resourceType = 'image') =>
  cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
