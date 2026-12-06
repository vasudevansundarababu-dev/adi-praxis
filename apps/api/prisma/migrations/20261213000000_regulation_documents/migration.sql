-- D-173 (A2 §2, UC1): a regulation's text is a policy document of its own kind, kept apart from bank rules and SOPs.
-- Additive: the kind check gains 'regulation'; no row changes.
ALTER TABLE "PolicyDocument" DROP CONSTRAINT "PolicyDocument_library_kind_check";
ALTER TABLE "PolicyDocument" ADD CONSTRAINT "PolicyDocument_library_kind_check" CHECK ("library_kind" IS NULL OR "library_kind" IN ('official_text', 'bank_policy', 'sop', 'regulation'));
