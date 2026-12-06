-- Owner, 27 Nov 2026 ("this is the correct interpretation of rule and it is correctly applied when"): what backs each
-- line of an approved rule version: a document quote, the expert's confirmation, or the expert's clarification
-- (who, when, the document version). Set when the version is approved; additive and nullable (older approvals stay as they were).
ALTER TABLE "PolicyRuleVersion" ADD COLUMN "backing" JSONB;
