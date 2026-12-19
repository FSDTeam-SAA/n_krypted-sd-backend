import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';

const upload = jest.fn(async (buffer, folder) => ({
  public_id: `${folder}/${buffer.toString('hex')}`,
  secure_url: `https://example.com/${buffer.toString('hex')}.png`
}));
let menuUploads = 0;
const uploadMenu = jest.fn(async (buffer, folder, kind) => ({
  public_id: `${folder}/menu-${++menuUploads}${kind === 'pdf' ? '.pdf' : ''}`,
  secure_url: `https://example.com/menu-${menuUploads}.${kind === 'pdf' ? 'pdf' : 'png'}`,
  bytes: buffer.length
}));
const deleteAsset = jest.fn(async () => ({}));
jest.unstable_mockModule('../utils/cloudinaryUpload.js', () => ({
  streamUpload: upload,
  toImageAsset: (result) => result,
  deleteCloudinaryImage: jest.fn(async () => ({})),
  uploadMenuFile: uploadMenu,
  deleteCloudinaryAsset: deleteAsset
}));

let mongo;
let app;
let ownerToken;
let customerToken;
let restaurantId;
beforeAll(async () => {
  process.env.JWT_SECRET = 'feedback-test-secret';
  process.env.NODE_ENV = 'test';
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: app } = await import('../app.js'));
  for (const role of ['restaurant_owner', 'user']) {
    const response = await request(app).post('/api/auth/register').send({
      name: role, email: `${role}@feedback.example`, password: 'password123', role
    });
    expect(response.status).toBe(201);
    if (role === 'restaurant_owner') ownerToken = response.body.token;
    else customerToken = response.body.token;
  }
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

const submission = (options = {}) => {
  const dishes = Array.from({ length: options.dishCount ?? 3 }, (_, index) => ({
    name: `Signature ${index + 1}`, description: `Description ${index + 1}`,
    price: 10 + index, imageIndexes: [2 + index],
    signatureOrder: options.orders ? options.orders[index] : index + 1
  }));
  let req = request(app).post('/api/owner/restaurant')
    .set('Authorization', `Bearer ${options.token ?? ownerToken}`)
    .field('title', 'Feedback Restaurant')
    .field('description', 'A complete registration')
    .field('location', JSON.stringify(options.location ?? { address: 'Test street', city: 'Berlin', country: 'Deutschland', latitude: 52.52, longitude: 13.405 }))
    .field('restaurantImageCount', '2')
    .field('photoCategories', JSON.stringify(options.photoCategories ?? ['interior', 'exterior']))
    .field('signatureDishes', JSON.stringify(dishes));
  for (let i = 0; i < 2 + dishes.length; i++) {
    req = req.attach('images', Buffer.from(`photo-${i}`), { filename: `${i}.png`, contentType: 'image/png' });
  }
  return req;
};

test('invalid coordinates and incomplete photo sections fail before upload or DB writes', async () => {
  const badLocation = await submission({ location: { latitude: '', longitude: '' } });
  expect(badLocation.status).toBe(400);
  const badPhotos = await submission({ photoCategories: ['interior', 'interior'] });
  expect(badPhotos.status).toBe(400);
  const tooMany = await submission({ dishCount: 4 });
  expect(tooMany.status).toBe(400);
  const missingPosition = await submission({ orders: [1, undefined, 3] });
  expect(missingPosition.status).toBe(400);
  expect(missingPosition.body.message).toMatch(/Position/);
  const duplicatePosition = await submission({ orders: [1, 2, 2] });
  expect(duplicatePosition.status).toBe(400);
  const outOfRange = await submission({ orders: [1, 2, 4] });
  expect(outOfRange.status).toBe(400);
  expect(upload).not.toHaveBeenCalled();
  expect(await mongoose.model('Restaurant').countDocuments()).toBe(0);
});

test('one owner submission saves three described dishes and correctly categorized photos', async () => {
  const response = await submission({ orders: [3, 1, 2] });
  expect(response.status).toBe(201);
  const restaurant = response.body.restaurant;
  restaurantId = restaurant._id;
  expect(restaurant.approvalStatus).toBe('pending');
  expect(restaurant.photoCategories).toEqual(['interior', 'exterior']);
  expect(restaurant.images).toHaveLength(2);
  expect(restaurant.dishes).toHaveLength(3);
  expect(restaurant.price).toBe(10);
  // Dishes come back sorted by position: submitted dish i had position [3, 1, 2][i].
  const submittedIndexByPosition = [1, 2, 0];
  for (let position = 1; position <= 3; position++) {
    const dish = restaurant.dishes[position - 1];
    const i = submittedIndexByPosition[position - 1];
    expect(dish.isSignatureDish).toBe(true);
    expect(dish.signatureOrder).toBe(position);
    expect(dish.description).toBe(`Description ${i + 1}`);
    expect(dish.images).toEqual([`https://example.com/${Buffer.from(`photo-${i + 2}`).toString('hex')}.png`]);
  }
  const fetched = await request(app).get('/api/owner/restaurant').set('Authorization', `Bearer ${ownerToken}`);
  expect(fetched.body.restaurant.photoCategories).toEqual(['interior', 'exterior']);
  expect(fetched.body.restaurant.dishes).toHaveLength(3);
});

test.each([1, 2])('registration also accepts %i signature dishes', async (dishCount) => {
  const owner = await request(app).post('/api/auth/register').send({
    name: `Owner ${dishCount}`, email: `owner-${dishCount}@feedback.example`,
    password: 'password123', role: 'restaurant_owner'
  });
  expect(owner.status).toBe(201);
  const response = await submission({ dishCount, token: owner.body.token });
  expect(response.status).toBe(201);
  expect(response.body.restaurant.dishes).toHaveLength(dishCount);
});

test('owner cannot add a fourth signature dish through either API surface', async () => {
  const legacy = await request(app).post(`/api/restaurants/${restaurantId}/dishes`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ name: 'Fourth', description: 'Description', price: 15, isSignatureDish: true });
  expect(legacy.status).toBe(400);
  const native = await request(app).post('/api/v1/owner/dishes')
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ name: 'Fourth', description: 'Description', price: 15, isSignature: true });
  expect(native.status).toBe(400);
  expect(await mongoose.model('Dish').countDocuments({ restaurant: restaurantId })).toBe(3);
});

test('a taken signature position is rejected until its dish moves elsewhere', async () => {
  const Dish = mongoose.model('Dish');
  const at = async (position) => Dish.findOne({ restaurant: restaurantId, signatureOrder: position });
  const [first, second, third] = [await at(1), await at(2), await at(3)];
  const edit = (dish, body) => request(app).put(`/api/restaurants/${restaurantId}/dishes/${dish._id}`)
    .set('Authorization', `Bearer ${ownerToken}`).send(body);

  const taken = await edit(first, { signatureOrder: 2 });
  expect(taken.status).toBe(409);
  expect(taken.body.message).toContain(second.name);
  expect((await Dish.findById(first._id)).signatureOrder).toBe(1);

  const ownPosition = await edit(first, { name: 'Renamed first', signatureOrder: 1 });
  expect(ownPosition.status).toBe(200);

  const unmarked = await edit(third, { isSignatureDish: false });
  expect(unmarked.status).toBe(200);
  expect((await Dish.findById(third._id)).signatureOrder).toBeUndefined();

  const moved = await edit(first, { signatureOrder: 3 });
  expect(moved.status).toBe(200);
  expect(moved.body.restaurant.dishes.map((dish) => dish.signatureOrder)).toEqual([2, 3, null]);

  const withoutPosition = await edit(third, { isSignatureDish: true });
  expect(withoutPosition.status).toBe(400);
  expect(withoutPosition.body.message).toMatch(/Position/);

  const native = await request(app).patch(`/api/v1/owner/dishes/${third._id}`)
    .set('Authorization', `Bearer ${ownerToken}`).send({ isSignature: true, signatureOrder: 2 });
  expect(native.status).toBe(409);

  const remarked = await edit(third, { isSignatureDish: true, signatureOrder: 1 });
  expect(remarked.status).toBe(200);
  expect(remarked.body.restaurant.dishes.map((dish) => dish.signatureOrder)).toEqual([1, 2, 3]);
});

test('a full set of signature positions can be reordered by swapping', async () => {
  const Dish = mongoose.model('Dish');
  const at = async (position) => Dish.findOne({ restaurant: restaurantId, signatureOrder: position });
  const [first, second, third] = [await at(1), await at(2), await at(3)];

  const swapped = await request(app).put(`/api/restaurants/${restaurantId}/dishes/${first._id}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ signatureOrder: 3, swapSignatureOrder: true });
  expect(swapped.status).toBe(200);
  expect(swapped.body.restaurant.dishes.map((dish) => dish.name)).toEqual([third.name, second.name, first.name]);
  expect(swapped.body.restaurant.dishes.map((dish) => dish.signatureOrder)).toEqual([1, 2, 3]);

  const native = await request(app).patch(`/api/v1/owner/dishes/${second._id}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ signatureOrder: 1, swapSignatureOrder: 'true' });
  expect(native.status).toBe(200);
  expect((await Dish.findById(second._id)).signatureOrder).toBe(1);
  expect((await Dish.findById(third._id)).signatureOrder).toBe(2);
  expect((await Dish.findById(first._id)).signatureOrder).toBe(3);
});

test('categorized restaurant photos survive edits and all signature dishes reach customer details', async () => {
  const edited = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ title: 'Updated Restaurant', existingImages: ['https://example.com/outside.png', 'https://example.com/inside.png'], photoCategories: ['exterior', 'interior'] });
  expect(edited.status).toBe(200);
  expect(edited.body.restaurant.photoCategories).toEqual(['exterior', 'interior']);
  await mongoose.model('Restaurant').findByIdAndUpdate(restaurantId, { status: 'active' });
  const details = await request(app).get(`/api/deals/${restaurantId}`);
  expect(details.status).toBe(200);
  expect(details.body.deal.dishes).toHaveLength(3);
});

test('legacy edits without category metadata preserve categorized restaurant photos', async () => {
  const edited = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ title: 'Metadata edit', existingImages: ['https://example.com/inside.png', 'https://example.com/outside.png'] });
  expect(edited.status).toBe(200);
  expect(edited.body.restaurant.photoCategories).toEqual(['interior', 'exterior']);
  const saved = await mongoose.model('Restaurant').findById(restaurantId);
  expect(saved.gallery.map((image) => image.category)).toEqual(['interior', 'exterior']);
});

test('dashboard multipart edits categorize retained photos before new uploads', async () => {
  const response = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .field('existingImages', JSON.stringify(['https://example.com/inside.png', 'https://example.com/outside.png']))
    .field('photoCategories', JSON.stringify(['interior', 'exterior', 'other']))
    .attach('images', Buffer.from('terrace'), { filename: 'terrace.png', contentType: 'image/png' });
  expect(response.status).toBe(200);
  expect(response.body.restaurant.photoCategories).toEqual(['interior', 'exterior', 'other']);
  expect(response.body.restaurant.images[2]).toBe(`https://example.com/${Buffer.from('terrace').toString('hex')}.png`);
});

test('check-in rejects missing/far GPS data and accepts a nearby customer', async () => {
  for (const body of [{}, { lat: 53, lng: 13.405 }, { lat: '', lng: '' }]) {
    const response = await request(app).post(`/api/v1/restaurants/${restaurantId}/check-ins`)
      .set('Authorization', `Bearer ${customerToken}`).send(body);
    expect(response.status).toBe(400);
  }
  for (const body of [{}, { latitude: '', longitude: '' }, { latitude: 53, longitude: 13.405 }]) {
    const response = await request(app).post('/api/check-ins')
      .set('Authorization', `Bearer ${customerToken}`).send({ restaurantId, ...body });
    expect(response.status).toBe(400);
  }
  const near = await request(app).post('/api/check-ins')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({ restaurantId, latitude: 52.5201, longitude: 13.405, accuracy: 10, partySize: 1 });
  expect(near.status).toBe(201);
  expect(near.body.data.distanceMeters).toBeLessThan(100);
  expect(await mongoose.model('CheckIn').countDocuments()).toBe(1);
});

test('invalid gallery edits fail before any new Cloudinary uploads', async () => {
  const previousUploads = upload.mock.calls.length;
  const cap = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .field('existingImages', JSON.stringify(Array.from({ length: 10 }, (_, i) => `https://example.com/retained-${i}.png`)))
    .attach('images', Buffer.from('extra'), { filename: 'extra.png', contentType: 'image/png' });
  expect(cap.status).toBe(400);
  const categories = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .field('photoCategories', JSON.stringify(['not-a-category']))
    .attach('images', Buffer.from('wrong-category'), { filename: 'category.png', contentType: 'image/png' });
  expect(categories.status).toBe(400);
  const lead = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .field('leadImageIndex', '99')
    .attach('images', Buffer.from('wrong-lead'), { filename: 'lead.png', contentType: 'image/png' });
  expect(lead.status).toBe(400);
  expect(upload.mock.calls.length).toBe(previousUploads);
});

test('retained categorized gallery and dish photos keep their original asset metadata', async () => {
  const Restaurant = mongoose.model('Restaurant');
  const Dish = mongoose.model('Dish');
  await Restaurant.updateOne({ _id: restaurantId }, { gallery: [{ public_id: 'cloudinary/original-restaurant', secure_url: 'https://example.com/real-restaurant.png', category: 'interior', width: 1200, height: 900 }] });
  const gallery = await request(app).put(`/api/admin/restaurants/${restaurantId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ existingImages: ['https://example.com/real-restaurant.png'], photoCategories: ['exterior'] });
  expect(gallery.status).toBe(200);
  const savedGallery = (await Restaurant.findById(restaurantId)).gallery[0];
  expect(savedGallery.public_id).toBe('cloudinary/original-restaurant');
  expect(savedGallery.width).toBe(1200);
  expect(savedGallery.category).toBe('exterior');
  const dish = await Dish.findOne({ restaurant: restaurantId });
  const originalId = dish.images[0].public_id;
  const dishResult = await request(app).put(`/api/restaurants/${restaurantId}/dishes/${dish._id}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ existingImages: [dish.images[0].secure_url] });
  expect(dishResult.status).toBe(200);
  expect((await Dish.findById(dish._id)).images[0].public_id).toBe(originalId);
});

describe('restaurant menu', () => {
  const pdf = Buffer.from('%PDF-1.7 menu');
  const menu = (token, attach) => {
    const req = request(app).post(`/api/restaurants/${restaurantId}/menu`).set('Authorization', `Bearer ${token}`);
    return attach ? attach(req) : req;
  };

  test('only the owner or an admin can upload, and only a real PDF or image', async () => {
    const stranger = await menu(customerToken, (req) => req.attach('menu', pdf, { filename: 'menu.pdf', contentType: 'application/pdf' }));
    expect(stranger.status).toBe(403);
    const text = await menu(ownerToken, (req) => req.attach('menu', Buffer.from('hi'), { filename: 'menu.txt', contentType: 'text/plain' }));
    expect(text.status).toBe(400);
    expect(text.body.message).toMatch(/PDF oder Bild/);
    const fakePdf = await menu(ownerToken, (req) => req.attach('menu', Buffer.from('<html>'), { filename: 'menu.pdf', contentType: 'application/pdf' }));
    expect(fakePdf.status).toBe(400);
    const bigPdf = Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]);
    const tooBig = await menu(ownerToken, (req) => req.attach('menu', bigPdf, { filename: 'menu.pdf', contentType: 'application/pdf' }));
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.message).toMatch(/10 MB/);
    const missing = await menu(ownerToken);
    expect(missing.status).toBe(400);
    expect(uploadMenu).not.toHaveBeenCalled();
  });

  test('the owner uploads a PDF, replaces it with an image and customers see it', async () => {
    const first = await menu(ownerToken, (req) => req.attach('menu', pdf, { filename: 'menu.pdf', contentType: 'application/pdf' }));
    expect(first.status).toBe(200);
    expect(first.body.restaurant.menu).toMatchObject({ type: 'pdf', url: 'https://example.com/menu-1.pdf' });
    expect(uploadMenu).toHaveBeenLastCalledWith(expect.any(Buffer), `restaurants/${restaurantId}/menu`, 'pdf');

    const replaced = await menu(ownerToken, (req) => req.attach('menu', Buffer.from('png'), { filename: 'menu.png', contentType: 'image/png' }));
    expect(replaced.status).toBe(200);
    expect(replaced.body.restaurant.menu).toMatchObject({ type: 'image', url: 'https://example.com/menu-2.png' });
    expect(deleteAsset).toHaveBeenLastCalledWith(`restaurants/${restaurantId}/menu/menu-1.pdf`, 'raw');

    const details = await request(app).get(`/api/deals/${restaurantId}`);
    expect(details.status).toBe(200);
    expect(details.body.deal.menu).toMatchObject({ type: 'image', url: 'https://example.com/menu-2.png' });
  });

  test('the owner can remove the menu', async () => {
    const removed = await request(app).delete(`/api/restaurants/${restaurantId}/menu`).set('Authorization', `Bearer ${ownerToken}`);
    expect(removed.status).toBe(200);
    expect(removed.body.restaurant.menu).toBeNull();
    expect(deleteAsset).toHaveBeenLastCalledWith(`restaurants/${restaurantId}/menu/menu-2`, 'image');
    expect((await mongoose.model('Restaurant').findById(restaurantId)).menu).toBeUndefined();
  });
});
