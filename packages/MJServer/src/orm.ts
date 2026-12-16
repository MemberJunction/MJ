import sql from 'mssql';
import { configInfo, dbDatabase, dbHost, dbPassword, dbPort, dbUsername, dbInstanceName, dbTrustServerCertificate } from './config.js';

const createMSSQLConfig = (): sql.config => {
  const mssqlConfig: sql.config = {
    server: dbHost,
    port: dbPort,
    user: dbUsername,
    password: dbPassword,
    database: dbDatabase,
    requestTimeout: configInfo.databaseSettings.requestTimeout,
    connectionTimeout: configInfo.databaseSettings.connectionTimeout,
    pool: {
      max: configInfo.databaseSettings.connectionPool?.max ?? 50,
      min: configInfo.databaseSettings.connectionPool?.min ?? 5,
      idleTimeoutMillis: configInfo.databaseSettings.connectionPool?.idleTimeoutMillis ?? 30000,
      acquireTimeoutMillis: configInfo.databaseSettings.connectionPool?.acquireTimeoutMillis ?? 30000,
    },
    options: {
      encrypt: true, // Use encryption
      enableArithAbort: true,
    },
  };
  
  if (dbInstanceName !== null && dbInstanceName !== undefined && dbInstanceName.trim().length > 0) {
    mssqlConfig.options = {
      ...mssqlConfig.options,
      instanceName: dbInstanceName,
    };
  }
  
  if (dbTrustServerCertificate !== null && dbTrustServerCertificate !== undefined) {
    mssqlConfig.options = {
      ...mssqlConfig.options,
      trustServerCertificate: dbTrustServerCertificate === 'Y',
    };
  }

  //console.log({ mssqlConfig: { ...mssqlConfig, password: '***' } });
  return mssqlConfig;
};

/**
 * Only the separately configured read-only SQL Server pool is eligible.
 * mssql's default probe catches server-side failures invisible to the socket.
 * Leave the key absent for that default. An explicit undefined disables checks.
 */
export function CreateReadOnlyMSSQLConfig(
  user: string,
  password: string,
  validation?: typeof configInfo.databaseSettings.connectionPool.readOnlyValidation
): sql.config & { validateConnection?: 'socket' } {
  const base = { ...createMSSQLConfig(), user, password };
  return validation === 'socket' ? { ...base, validateConnection: 'socket' } : base;
}

export default createMSSQLConfig;
