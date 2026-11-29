import dotenv from 'dotenv';
// Clear empty-string inherited variables from PM2/shell so .env can populate them without overriding real env vars
if (process.env.DB_PASSWORD === '') delete process.env.DB_PASSWORD;
if (process.env.JWT_SECRET === '') delete process.env.JWT_SECRET;
dotenv.config();
import mysql, { PoolConnection } from 'mysql2/promise';
import bcrypt from 'bcryptjs';

const isDevLike = ['development', 'test'].includes(process.env.NODE_ENV || '');
if (!process.env.DB_PASSWORD && !isDevLike) {
  console.error('[DB] FATAL: DB_PASSWORD is required.');
  process.exit(1);
}

// Database configuration loaded from environment variables
const DB_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT || '3306', 10),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'graphia',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
};

function createPool() {
  return mysql.createPool(DB_CONFIG);
}

export let pool = createPool();

// Query helper — auto-recreates pool on connection errors
export async function query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  try {
    const [rows] = await pool.execute(sql, params);
    return rows as T[];
  } catch (err: any) {
    console.error('[DB] Query error:', err.message);
    if (
      err.code === 'PROTOCOL_CONNECTION_LOST' ||
      err.code === 'ECONNRESET' ||
      err.code === 'ECONNREFUSED'
    ) {
      console.warn('[DB] Recreating pool after connection loss...');
      pool = createPool();
    }
    throw err;
  }
}

// Init — auto-creates database + tables, retries forever if MySQL is down
export async function initDB() {
  let retries = 0;

  while (true) {
    let conn: PoolConnection | undefined;
    try {
      // Connect without selecting DB first — ensures DB gets created if missing
      const tempConn = await mysql.createConnection({
        host: DB_CONFIG.host,
        port: DB_CONFIG.port,
        user: DB_CONFIG.user,
        password: DB_CONFIG.password,
      });
      await tempConn.execute(
        `CREATE DATABASE IF NOT EXISTS \`${DB_CONFIG.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
      console.log(`[DB] Database '${DB_CONFIG.database}' ensured ✓`);
      await tempConn.end();

      // Recreate pool now that DB exists
      pool = createPool();
      conn = await pool.getConnection();
      console.log('[DB] Connected ✓');

      await conn.execute(`
        CREATE TABLE IF NOT EXISTS users (
          id         INT AUTO_INCREMENT PRIMARY KEY,
          name       VARCHAR(100) NOT NULL,
          email      VARCHAR(150) NOT NULL UNIQUE,
          password   VARCHAR(255) NOT NULL,
          mobile     VARCHAR(20),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add mobile column if it doesn't exist (for existing tables)
      try {
        await conn.execute('ALTER TABLE users ADD COLUMN mobile VARCHAR(20)');
      } catch (err: any) {
        // Column might already exist, ignore error
        if (err.code !== 'ER_DUP_FIELDNAME') {
          console.warn('[DB] Note on mobile column:', err.message);
        }
      }

      await conn.execute(`
        CREATE TABLE IF NOT EXISTS reports (
          id          INT AUTO_INCREMENT PRIMARY KEY,
          user_id     INT NOT NULL,
          grade       VARCHAR(50),
          report_text LONGTEXT,
          probability VARCHAR(255),
          is_high_probability BOOLEAN DEFAULT FALSE,
          student_name VARCHAR(100),
          student_age VARCHAR(10),
          contact_info VARCHAR(200),
          created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
      `);

      await conn.execute(`
        CREATE TABLE IF NOT EXISTS payments (
          id              INT AUTO_INCREMENT PRIMARY KEY,
          user_id         INT NOT NULL,
          amount          DECIMAL(10, 2) NOT NULL,
          currency        VARCHAR(10) DEFAULT 'USD',
          status          ENUM('completed', 'pending', 'failed') DEFAULT 'pending',
          payment_method  VARCHAR(50),
          description     TEXT,
          payment_date    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
      `);

      // Mark payments made with Razorpay test keys so they never count as revenue
      try {
        await conn.execute('ALTER TABLE payments ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE');
      } catch (err: any) {
        if (err.code !== 'ER_DUP_FIELDNAME') {
          console.warn('[DB] Note on payments.is_test column:', err.message);
        }
      }

      // Track whether each paid credit has been consumed by /api/analyze
      let addedConsumedCol = false;
      try {
        await conn.execute('ALTER TABLE payments ADD COLUMN consumed TINYINT NOT NULL DEFAULT 0');
        addedConsumedCol = true;
      } catch (err: any) {
        if (err.code !== 'ER_DUP_FIELDNAME') {
          console.warn('[DB] Note on payments.consumed column:', err.message);
        }
      }

      // One-time backfill for pre-existing users: mark up to report_count completed payments as consumed
      if (addedConsumedCol) {
        try {
          const [usersWithPayments] = await conn.execute<any[]>(
            "SELECT user_id, COUNT(*) AS pay_count FROM payments WHERE status = 'completed' GROUP BY user_id"
          );
          for (const row of usersWithPayments as any[]) {
            const [repRows] = await conn.execute<any[]>(
              'SELECT COUNT(*) AS rep_count FROM reports WHERE user_id = ?',
              [row.user_id]
            );
            const usedCount = Math.min(
              Number((repRows as any[])[0]?.rep_count || 0),
              Number(row.pay_count || 0)
            );
            if (usedCount > 0) {
              await conn.execute(
                `UPDATE payments SET consumed = 1
                 WHERE user_id = ? AND status = 'completed'
                 ORDER BY id ASC LIMIT ${usedCount}`,
                [row.user_id]
              );
            }
          }
          console.log('[DB] Migrated historical payments.consumed status ✓');
        } catch (migErr: any) {
          console.warn('[DB] Migration note on payments.consumed:', migErr.message);
        }
      }

      // Create admin user if not exists
      const adminExists = await query('SELECT id FROM users WHERE email = ?', ['admin@graphiacheck.in']);
      if (adminExists.length === 0) {
        const adminPassword = await bcrypt.hash('Admin@123', 10);
        await conn.execute(
          'INSERT INTO users (name, email, password) VALUES (?, ?, ?)',
          ['Admin', 'admin@graphiacheck.in', adminPassword]
        );
        console.log('[DB] Admin user created ✓');
      }

      console.log('[DB] Tables ready ✓');
      break;
    } catch (err: any) {
      retries++;
      console.error(`[DB] Connection failed (attempt ${retries}). Retrying in 5s...`, err.message);
      await new Promise(r => setTimeout(r, 5000));
      pool = createPool();
    } finally {
      conn?.release();
    }
  }
}
