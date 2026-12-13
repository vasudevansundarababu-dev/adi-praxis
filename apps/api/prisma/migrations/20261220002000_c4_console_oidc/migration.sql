ALTER TABLE "Session"
    ADD COLUMN "oidc_issuer" TEXT,
    ADD COLUMN "oidc_client_id" TEXT,
    ADD COLUMN "oidc_sid" TEXT;

CREATE INDEX "Session_oidc_issuer_oidc_client_id_oidc_sid_idx"
    ON "Session"("oidc_issuer", "oidc_client_id", "oidc_sid");

CREATE TABLE "OidcLoginAttempt" (
    "browserHash" TEXT NOT NULL PRIMARY KEY,
    "state" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "verifier" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "OidcRealmSession" (
    "issuer" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "sid" TEXT NOT NULL,
    "subject" TEXT,
    "revokedAt" TIMESTAMP(3),
    PRIMARY KEY ("issuer", "clientId", "sid")
);

CREATE TABLE "OidcLogoutReceipt" (
    "issuer" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    PRIMARY KEY ("issuer", "clientId", "jti")
);

ALTER TABLE "AuditEvent"
    ADD COLUMN "actor_name" TEXT,
    ADD COLUMN "actor_role" TEXT,
    ADD COLUMN "skill_name" TEXT,
    ADD COLUMN "skill_invocation_ref" TEXT;
