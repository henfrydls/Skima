import { prisma } from '../../db.js';
import { issueToken } from '../../middleware/auth.js';

// An admin token for the password stored right now, as login would issue it.
export async function adminToken(expiresIn) {
  const config = await prisma.systemConfig.findFirst();
  return issueToken(config?.adminPassword, expiresIn);
}
