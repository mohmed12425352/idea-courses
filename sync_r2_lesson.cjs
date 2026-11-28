const { Pool } = require("pg");

const NEON_DB_URL = "postgresql://neondb_owner:npg_Yeu12bSqwCBF@ep-noisy-poetry-bdyesu0x-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require";

const lessonId = process.argv[2];
const streamUrl = process.argv[3];

if (!lessonId || !streamUrl) {
  console.error("Usage: node sync_r2_lesson.cjs <lessonId> <streamUrl>");
  process.exit(1);
}

const pool = new Pool({ connectionString: NEON_DB_URL });

async function sync() {
  try {
    await pool.query(
      `UPDATE app_lessons 
       SET attachment_url = NULL, r2_url = $1, youtube_url = COALESCE(NULLIF(youtube_url, ''), $1) 
       WHERE id = $2`,
      [streamUrl, lessonId]
    );
    console.log(`[Neon DB Synced] Lesson ${lessonId} -> R2 URL: ${streamUrl}`);
    await pool.end();
  } catch (err) {
    console.error("Failed to update Neon DB:", err.message);
    await pool.end();
    process.exit(1);
  }
}

sync();
