
require("dotenv").config();

const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "true"
    ? { rejectUnauthorized: false }
    : undefined
});

pool.on("error", (error) => {
  console.error("Unexpected database error:", error.message);
});

async function testDatabase() {
  const result = await pool.query("SELECT NOW() AS current_time");
  console.log("NEBULA database connected:", result.rows[0].current_time);
}

module.exports = {
  pool,
  testDatabase
};
