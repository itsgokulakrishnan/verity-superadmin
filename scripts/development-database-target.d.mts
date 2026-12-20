export const developmentDatabaseTarget: Readonly<{
  database: string;
  branchId: string;
  endpointId: string;
  directHost: string;
}>;

export function getLocalAdminOrigin(value?: string): string;

export function getDevelopmentDatabaseConnections(environment?: NodeJS.ProcessEnv): {
  directConnectionString: string;
  pooledConnectionString: string;
};

export function assertDevelopmentAuthBaseUrl(value: string): URL;

export function assertDevelopmentDatabaseBranch(queryable: {
  query(text: string): Promise<{
    rows: Array<{
      database: string | null;
      branch_id: string | null;
      endpoint_id: string | null;
    }>;
  }>;
}): Promise<void>;
