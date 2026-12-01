/**
 * checkDb.js
 *
 * Utility script that loads env config, tests the Sequelize connection, and
 * prints the registered model names. Exits non-zero if the database check fails.
 */
import "../config/loadEnv.js";
import sequelize, { testDatabaseConnection } from "../config/db.js";
import * as models from "../models/index.js";

const checkDatabase = async () => {
  try {
    await testDatabaseConnection();
    const registeredModels = Object.keys(models).filter((key) => key !== "sequelize");
    console.log("Registered Sequelize models:", registeredModels.join(", "));
  } catch (error) {
    console.error("Database check failed:", error.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close().catch(() => {});
  }
};

checkDatabase();
