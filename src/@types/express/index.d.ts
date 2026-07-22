// src/@types/express/index.d.ts

import { Role } from '@prisma/client';

declare global {
  namespace Express {
    interface Request {
      user: {
        id: string;
        name: string;
        email: string;
      };
      userId?: string;
      tenantId?: string;
      role?: Role;
    }
  }
}

export {};
