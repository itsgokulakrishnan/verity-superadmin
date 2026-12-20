import assert from "node:assert/strict";
import test from "node:test";
import {
  assertDevelopmentAuthBaseUrl,
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
  getLocalAdminOrigin,
} from "../scripts/development-database-target.mjs";

const developmentEnvironment = {
  DATABASE_URL_UNPOOLED:
    "postgresql://admin@ep-sweet-rice-bebkkoz6.c-9.us-east-2.aws.neon.tech/neondb",
  DATABASE_URL:
    "postgresql://admin@ep-sweet-rice-bebkkoz6-pooler.c-9.us-east-2.aws.neon.tech/neondb",
  NEON_AUTH_BASE_URL:
    "https://ep-sweet-rice-bebkkoz6.neonauth.c-9.us-east-2.aws.neon.tech/neondb/auth",
};

test("account setup accepts only the authorized development database and Auth branch", () => {
  assert.doesNotThrow(() => getDevelopmentDatabaseConnections(developmentEnvironment));
  assert.doesNotThrow(() =>
    assertDevelopmentAuthBaseUrl(developmentEnvironment.NEON_AUTH_BASE_URL),
  );
  assert.equal(getLocalAdminOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.throws(
    () => getDevelopmentDatabaseConnections({
      ...developmentEnvironment,
      DATABASE_URL_UNPOOLED:
        "postgresql://admin@production.c-9.us-east-2.aws.neon.tech/neondb",
    }),
    /authorized development branch/,
  );
  assert.throws(
    () => assertDevelopmentAuthBaseUrl(
      "https://production.neonauth.c-9.us-east-2.aws.neon.tech/neondb/auth",
    ),
    /authorized development branch/,
  );
  assert.throws(
    () => getLocalAdminOrigin("https://admin.example.com"),
    /localhost or 127.0.0.1/,
  );
});

test("account setup stops if the connected database branch identity differs", async () => {
  await assertDevelopmentDatabaseBranch({
    async query() {
      return {
        rows: [{
          database: "neondb",
          branch_id: "br-falling-frog-be8oqcyu",
          endpoint_id: "ep-sweet-rice-bebkkoz6",
        }],
      };
    },
  });

  await assert.rejects(
    assertDevelopmentDatabaseBranch({
      async query() {
        return {
          rows: [{
            database: "neondb",
            branch_id: "production",
            endpoint_id: "ep-sweet-rice-bebkkoz6",
          }],
        };
      },
    }),
    /authorized development branch/,
  );
});
