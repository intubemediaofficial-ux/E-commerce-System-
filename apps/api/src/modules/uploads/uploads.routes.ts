import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import multer from 'multer';
import { env, uploadDir } from '../../config/env';
import { created } from '../../lib/http';
import { badRequest } from '../../lib/errors';
import { asyncHandler } from '../../middleware/asyncHandler';
import { requirePermission } from '../../middleware/auth';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

function hasValidImageSignature(buf: Buffer, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mime === 'image/gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  return false;
}

/**
 * Images are stored on the local disk under `UPLOAD_DIR` and served read-only
 * from `/uploads`. Product records keep the returned relative path so the
 * storage backend can later move to S3 without a data migration.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

const router = Router();

router.post(
  '/images',
  requirePermission('product.update'),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) throw badRequest('VALIDATION_ERROR', 'An image file is required.');

    const extension = EXTENSIONS[file.mimetype];
    if (!extension || !hasValidImageSignature(file.buffer, file.mimetype)) {
      throw badRequest('VALIDATION_ERROR', 'Only valid JPEG, PNG, WebP and GIF images are supported.');
    }

    const now = new Date();
    const folder = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const target = path.join(uploadDir, folder);
    await fs.promises.mkdir(target, { recursive: true });

    const name = `${crypto.randomUUID()}${extension}`;
    await fs.promises.writeFile(path.join(target, name), file.buffer);

    return created(res, {
      url: `/uploads/${folder}/${name}`,
      size: file.size,
      contentType: file.mimetype,
    });
  }),
);

export default router;
