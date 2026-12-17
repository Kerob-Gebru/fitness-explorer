/**
 * setupDb.js
 *
 * Safely creates any missing Sequelize tables in the configured database
 * (DB_NAME / fitness_explorer) without altering or dropping existing tables.
 */
import "../config/loadEnv.js";
import sequelize, { testDatabaseConnection } from "../config/db.js";
import * as models from "../models/index.js";

const setupDatabase = async () => {
  try {
    await testDatabaseConnection();
    await sequelize.sync();
    const modelNames = Object.keys(models).filter((key) => key !== "sequelize");
    console.log("Missing tables created/verified for models:", modelNames.join(", "));
  } catch (error) {
    console.error("Database setup failed:", error.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close().catch(() => {});
  }
};

setupDatabase();
