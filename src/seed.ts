import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { getEnvironmentConfig } from './config/env.js';
import { Category } from './modules/category/category.model.js';
import { Product } from './modules/product/product.model.js';
import { Store } from './modules/store/store.model.js';
import { User } from './modules/user/user.model.js';

const DEMO_MANAGER_ID = '64c000000000000000000001';
const DEMO_STORE_ID = '64c000000000000000000002';
const DEMO_MANAGER_SUBJECT = 'greenbasket-demo-manager-seed-v1';
const DEMO_MANAGER_EMAIL = 'demo.manager@greenbasket.invalid';
const DEMO_STORE_SLUG = 'greenbasket-demo-store';

// Product prices are integer poisha; 100 poisha equals BDT 1.
class SeedSafetyError extends Error {}

const categorySeeds = [
  {
    name: 'Fresh Produce',
    slug: 'demo-fresh-produce',
    description: 'Demo fruits and vegetables.',
    imageId: '1542838132-92c53300491e',
  },
  {
    name: 'Dairy and Eggs',
    slug: 'demo-dairy-and-eggs',
    description: 'Demo dairy products and eggs.',
    imageId: '1550583724-b2692b85b150',
  },
  {
    name: 'Pantry Staples',
    slug: 'demo-pantry-staples',
    description: 'Demo grains, legumes, and baking essentials.',
    imageId: '1509440159596-0249088772ff',
  },
] as const;

interface ProductSeed {
  name: string;
  slug: string;
  categorySlug: string;
  description: string;
  imageId: string;
  unit: string;
  price: number;
  discountPrice?: number;
  stock: number;
}

const productSeeds: ProductSeed[] = [
  {
    name: 'Red Apples',
    slug: 'demo-red-apples',
    categorySlug: 'demo-fresh-produce',
    description: 'Crisp red apples for snacks and baking.',
    imageId: '1568702846914-96b305d2aaeb',
    unit: 'kg',
    price: 28000,
    discountPrice: 24000,
    stock: 35,
  },
  {
    name: 'Fresh Carrots',
    slug: 'demo-fresh-carrots',
    categorySlug: 'demo-fresh-produce',
    description: 'Fresh carrots for everyday cooking.',
    imageId: '1540420773420-3366772f4999',
    unit: 'kg',
    price: 9000,
    stock: 40,
  },
  {
    name: 'Bananas',
    slug: 'demo-bananas',
    categorySlug: 'demo-fresh-produce',
    description: 'Ripe bananas, ready to enjoy.',
    imageId: '1571771894821-ce9b6c11b08e',
    unit: 'dozen',
    price: 12000,
    discountPrice: 10000,
    stock: 24,
  },
  {
    name: 'Garden Tomatoes',
    slug: 'demo-garden-tomatoes',
    categorySlug: 'demo-fresh-produce',
    description: 'Juicy tomatoes for salads and sauces.',
    imageId: '1518977676601-b53f82aba655',
    unit: 'kg',
    price: 15000,
    stock: 0,
  },
  {
    name: 'Whole Milk',
    slug: 'demo-whole-milk',
    categorySlug: 'demo-dairy-and-eggs',
    description: 'Chilled whole milk.',
    imageId: '1628088062854-d1870b4553da',
    unit: '1 L',
    price: 9500,
    stock: 28,
  },
  {
    name: 'Farm Eggs',
    slug: 'demo-farm-eggs',
    categorySlug: 'demo-dairy-and-eggs',
    description: 'A carton of fresh eggs.',
    imageId: '1563636619-e9143da7973b',
    unit: 'dozen',
    price: 18000,
    discountPrice: 16000,
    stock: 18,
  },
  {
    name: 'Plain Yogurt',
    slug: 'demo-plain-yogurt',
    categorySlug: 'demo-dairy-and-eggs',
    description: 'Creamy plain yogurt.',
    imageId: '1563636619-e9143da7973b',
    unit: '500 g',
    price: 8500,
    stock: 20,
  },
  {
    name: 'Cheddar Cheese',
    slug: 'demo-cheddar-cheese',
    categorySlug: 'demo-dairy-and-eggs',
    description: 'Mild cheddar cheese for meals and snacks.',
    imageId: '1550583724-b2692b85b150',
    unit: '250 g',
    price: 32000,
    discountPrice: 29000,
    stock: 12,
  },
  {
    name: 'Basmati Rice',
    slug: 'demo-basmati-rice',
    categorySlug: 'demo-pantry-staples',
    description: 'Fragrant basmati rice.',
    imageId: '1566385101042-1a0aa0c1268c',
    unit: '5 kg bag',
    price: 85000,
    stock: 22,
  },
  {
    name: 'Red Lentils',
    slug: 'demo-red-lentils',
    categorySlug: 'demo-pantry-staples',
    description: 'Red lentils for soups and curries.',
    imageId: '1587049352851-8d4e89133924',
    unit: 'kg',
    price: 22000,
    discountPrice: 19500,
    stock: 30,
  },
  {
    name: 'Olive Oil',
    slug: 'demo-olive-oil',
    categorySlug: 'demo-pantry-staples',
    description: 'Olive oil for cooking and dressings.',
    imageId: '1488459716781-31db52582fe9',
    unit: '500 ml',
    price: 55000,
    stock: 14,
  },
  {
    name: 'Whole Wheat Bread',
    slug: 'demo-whole-wheat-bread',
    categorySlug: 'demo-pantry-staples',
    description: 'Freshly baked whole wheat bread.',
    imageId: '1509440159596-0249088772ff',
    unit: 'loaf',
    price: 12000,
    discountPrice: 10500,
    stock: 16,
  },
];

function imageUrl(imageId: string): string {
  // Replace these public demo URLs with uploaded catalogue images when ready.
  return `https://images.unsplash.com/photo-${imageId}?w=640&auto=format&fit=crop&q=80`;
}

async function ensureDemoManagerAndStore(): Promise<{
  managerCreated: boolean;
  storeCreated: boolean;
  store: InstanceType<typeof Store>;
}> {
  const [managerById, managerBySubject, managerByEmail, storeById, storeBySlug] =
    await Promise.all([
      User.findById(DEMO_MANAGER_ID).exec(),
      User.findOne({ authSubject: DEMO_MANAGER_SUBJECT }).exec(),
      User.findOne({ email: DEMO_MANAGER_EMAIL }).exec(),
      Store.findById(DEMO_STORE_ID).exec(),
      Store.findOne({ slug: DEMO_STORE_SLUG }).exec(),
    ]);

  const managerMatches = [
    managerById,
    managerBySubject,
    managerByEmail,
  ].filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
  const matchingManagerIds = new Set(
    managerMatches.map((candidate) => candidate._id.toString()),
  );
  if (matchingManagerIds.size > 1) {
    throw new SeedSafetyError('Demo manager identifiers conflict with existing user records.');
  }

  let manager = managerMatches[0];
  if (
    manager &&
    (
      manager._id.toString() !== DEMO_MANAGER_ID ||
      manager.authSubject !== DEMO_MANAGER_SUBJECT ||
      manager.email !== DEMO_MANAGER_EMAIL ||
      manager.role !== 'manager' ||
      manager.storeId?.toString() !== DEMO_STORE_ID
    )
  ) {
    throw new SeedSafetyError('Demo manager identity conflicts with existing user data.');
  }

  const storeMatches = [storeById, storeBySlug]
    .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
  const matchingStoreIds = new Set(
    storeMatches.map((candidate) => candidate._id.toString()),
  );
  if (matchingStoreIds.size > 1) {
    throw new SeedSafetyError('Demo store identifiers conflict with existing store records.');
  }

  let store = storeMatches[0];
  if (
    store &&
    (
      store._id.toString() !== DEMO_STORE_ID ||
      store.slug !== DEMO_STORE_SLUG ||
      store.managerId.toString() !== DEMO_MANAGER_ID
    )
  ) {
    throw new SeedSafetyError('Demo store identity conflicts with existing store data.');
  }
  if (store && store.status !== 'active') {
    throw new SeedSafetyError('The existing demo store is inactive; it was left unchanged.');
  }

  let managerCreated = false;
  if (!manager) {
    manager = await User.create({
      _id: new mongoose.Types.ObjectId(DEMO_MANAGER_ID),
      authSubject: DEMO_MANAGER_SUBJECT,
      name: 'DEMO ONLY - Manager (no login credentials)',
      email: DEMO_MANAGER_EMAIL,
      role: 'manager',
      status: 'pending',
      storeId: new mongoose.Types.ObjectId(DEMO_STORE_ID),
    });
    managerCreated = true;
  }

  let storeCreated = false;
  if (!store) {
    store = await Store.create({
      _id: new mongoose.Types.ObjectId(DEMO_STORE_ID),
      managerId: manager._id,
      name: 'GreenBasket Demo Store',
      slug: DEMO_STORE_SLUG,
      description: 'Demo store created by the local seed script.',
      status: 'active',
    });
    storeCreated = true;
  }

  return { managerCreated, storeCreated, store };
}

async function seedData(): Promise<void> {
  let categoriesCreated = 0;
  const categoriesBySlug = new Map<string, InstanceType<typeof Category>>();
  for (const categorySeed of categorySeeds) {
    let category = await Category.findOne({ slug: categorySeed.slug }).exec();
    if (category) {
      if (!category.isActive) {
        throw new SeedSafetyError(
          `Category "${categorySeed.slug}" already exists but is inactive; it was left unchanged.`,
        );
      }
    } else {
      category = await Category.create({
        name: categorySeed.name,
        slug: categorySeed.slug,
        description: categorySeed.description,
        imageUrl: imageUrl(categorySeed.imageId),
        isActive: true,
      });
      categoriesCreated += 1;
    }
    categoriesBySlug.set(categorySeed.slug, category);
  }

  const {
    managerCreated,
    storeCreated,
    store,
  } = await ensureDemoManagerAndStore();

  let productsCreated = 0;
  for (const productSeed of productSeeds) {
    const category = categoriesBySlug.get(productSeed.categorySlug);
    if (!category) {
      throw new SeedSafetyError(
        `Seed category "${productSeed.categorySlug}" could not be resolved.`,
      );
    }

    const existing = await Product.findOne({
      storeId: store._id,
      slug: productSeed.slug,
    }).exec();
    if (existing) continue;

    await Product.create({
      storeId: store._id,
      categoryId: category._id,
      name: productSeed.name,
      slug: productSeed.slug,
      description: productSeed.description,
      imageUrl: imageUrl(productSeed.imageId),
      unit: productSeed.unit,
      price: productSeed.price,
      ...(productSeed.discountPrice !== undefined
        ? { discountPrice: productSeed.discountPrice }
        : {}),
      stock: productSeed.stock,
      isActive: true,
    });
    productsCreated += 1;
  }

  console.info(
    `Demo seed complete. Added ${categoriesCreated} categories, ` +
    `${storeCreated ? 1 : 0} store, ${productsCreated} products, ` +
    `and ${managerCreated ? 1 : 0} demo manager.`,
  );
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV?.trim().toLowerCase() === 'production') {
    throw new SeedSafetyError('Refusing to run the seed when NODE_ENV is production.');
  }

  const config = getEnvironmentConfig();
  try {
    await connectDatabase(config.mongoUri);
    await seedData();
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  if (error instanceof SeedSafetyError) {
    console.error(error.message);
  } else if (
    error instanceof Error &&
    /^(Missing required|Invalid environment variable): [A-Z_]+$/.test(error.message)
  ) {
    console.error(error.message);
  } else {
    console.error('Demo seed failed. Existing records were not intentionally overwritten.');
  }
  process.exitCode = 1;
});
