-- Owner, 27 Nov 2026 (one-rule review screen): "understanding" is the AI's plain-words reading of a rule with the exact
-- source words for each line, checked word for word (a suggestion only). Widens the allowed values only; no row changes.
ALTER TABLE "PolicyRuleSuggestion" DROP CONSTRAINT "PolicyRuleSuggestion_source_check";
ALTER TABLE "PolicyRuleSuggestion" ADD CONSTRAINT "PolicyRuleSuggestion_source_check" CHECK ("source" IN ('disposition', 'enrichment', 'exclusion', 'exclusion_kept', 'understanding'));
