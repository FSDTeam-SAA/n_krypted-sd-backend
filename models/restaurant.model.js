import mongoose from 'mongoose';
import { imageSchema, pointSchema, stripPrivateFields } from './shared.js';

const openingHourSchema = new mongoose.Schema(
  {
    day: String,
    open: String,
    close: String,
    closed: { type: Boolean, default: false }
  },
  { _id: false }
);

// The restaurant's full menu: one PDF or one image.
const menuSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    publicId: { type: String, required: true },
    resourceType: { type: String, enum: ['image', 'raw'], required: true },
    kind: { type: String, enum: ['pdf', 'image'], required: true },
    bytes: Number,
    uploadedAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const restaurantSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true },
    shortDescription: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    address: { type: String, trim: true },
    city: { type: String, trim: true },
    country: { type: String, trim: true },
    description: { type: String, trim: true },
    leadImage: { type: String, default: '' },
    timeZone: { type: String, default: 'Europe/Berlin' },
    healthNotice: { type: String, default: '' },
    safetyComment: { type: String, default: '' },
    safetyDisclaimer: { type: String, default: '' },
    showTeamReviews: { type: Boolean, default: true },
    price: { type: Number, default: 0, min: 0 },
    location: {
      type: pointSchema,
      default: undefined
    },
    categories: [{ type: String, trim: true }],
    priceRange: {
      type: String,
      enum: ['$', '$$', '$$$', '$$$$'],
      default: '$$'
    },
    openingHours: [openingHourSchema],
    opensAt: Date,
    reservationRequired: Boolean,
    gallery: [imageSchema],
    menu: { type: menuSchema, default: undefined },
    offers: [{ type: String, trim: true }],
    rejectionReason: { type: String, trim: true },
    status: {
      type: String,
      enum: ['pending', 'active', 'inactive', 'blocked', 'deleted'],
      default: 'pending',
      index: true
    },
    ratingAverage: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
    viewCount: { type: Number, default: 0 },
    checkInCount: { type: Number, default: 0 },
    deletedAt: Date
  },
  {
    timestamps: true,
    toJSON: { transform: stripPrivateFields },
    toObject: { transform: stripPrivateFields }
  }
);

restaurantSchema.index({ location: '2dsphere' });
restaurantSchema.index({ name: 'text', address: 'text', categories: 'text' });
restaurantSchema.index({ status: 1, ratingAverage: -1 });

const Restaurant = mongoose.model('Restaurant', restaurantSchema);

export default Restaurant;
