import 'dotenv/config';
import mongoose from 'mongoose';
import Dish from '../models/dish.model.js';

// Gives every signature dish without a position (1-3) the lowest free position
// in its restaurant, oldest dish first. Existing positions are never changed.
// Preview by default; pass --apply to write.
const apply = process.argv.includes('--apply');
try {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  const dishes = await Dish.find({ isSignature: true, status: { $ne: 'deleted' } })
    .sort({ createdAt: 1 })
    .select('restaurant name signatureOrder createdAt');
  const byRestaurant = new Map();
  dishes.forEach((dish) => {
    const key = String(dish.restaurant);
    byRestaurant.set(key, [...(byRestaurant.get(key) || []), dish]);
  });

  const changes = [];
  for (const [restaurant, items] of byRestaurant) {
    const taken = new Set(items.map((dish) => dish.signatureOrder).filter(Number.isInteger));
    for (const dish of items.filter((item) => !Number.isInteger(item.signatureOrder))) {
      const free = [1, 2, 3].find((position) => !taken.has(position));
      if (!free) {
        console.warn(`Skipped "${dish.name}" (${dish.id}): restaurant ${restaurant} has no free position`);
        continue;
      }
      taken.add(free);
      changes.push({ id: dish._id, restaurant, name: dish.name, signatureOrder: free });
    }
  }

  console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', changes }, null, 2));
  if (apply && changes.length) {
    await Dish.bulkWrite(changes.map(({ id, signatureOrder }) => ({
      updateOne: { filter: { _id: id, signatureOrder: { $exists: false } }, update: { $set: { signatureOrder } } }
    })));
    console.log(`Updated ${changes.length} signature dishes.`);
  }
} finally {
  await mongoose.disconnect();
}
