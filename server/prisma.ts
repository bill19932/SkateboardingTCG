import { createRequire } from 'module';
const require = createRequire(import.meta.url);

let PrismaClient: any = null;
let prismaInstance: any = null;

function makeStub() {
  return {
    game: {
      create: async (_: any) => null,
      findUnique: async (_: any) => null,
      upsert: async (_: any) => null,
    },
    move: { create: async (_: any) => null },
  } as any;
}

try {
  const pkg = require('@prisma/client');
  PrismaClient = pkg && (pkg.PrismaClient || pkg.default?.PrismaClient || pkg.default) || pkg.PrismaClient;
  if (PrismaClient) {
    // @ts-ignore
    prismaInstance = global.__prisma ?? new PrismaClient();
    if (process.env.NODE_ENV !== 'production') global.__prisma = prismaInstance;
  }
} catch (e) {
  console.warn('Prisma client load failed, using stub', e && e.message ? e.message : e);
  prismaInstance = makeStub();
}

export const prisma = prismaInstance as any;
