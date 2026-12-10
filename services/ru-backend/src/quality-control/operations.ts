import { z } from 'zod';
import { personalDb } from '../db/personalDb';
import { QualityControlRepository } from '../repositories/qualityControlRepository';

if (require.main === module) {
  const day = z.iso.date().optional().safeParse(process.argv[2]);
  if (!day.success || process.argv.length > 3) {
    console.error('Usage: node dist/quality-control/operations.js [YYYY-MM-DD]');
    process.exitCode = 2;
  } else {
    new QualityControlRepository().operations(day.data)
      .then(report => console.log(JSON.stringify(report, null, 2)))
      .catch(() => { console.error('Quality Control operations report failed.'); process.exitCode = 1; })
      .finally(() => personalDb.close());
  }
}
