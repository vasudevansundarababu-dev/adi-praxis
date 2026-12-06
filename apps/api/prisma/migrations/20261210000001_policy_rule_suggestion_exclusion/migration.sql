-- Owner, 27 Nov 2026 ("AI suggests → human decides → excluded"): two more kinds of stored suggestion. "exclusion" is
-- the AI's suggestion that a draft doesn't belong in the library (a suggestion only); "exclusion_kept" records a person
-- pressing "Keep" for that exact rule version. Widens the allowed values only; no row changes.
ALTER TABLE "PolicyRuleSuggestion" DROP CONSTRAINT "PolicyRuleSuggestion_source_check";
ALTER TABLE "PolicyRuleSuggestion" ADD CONSTRAINT "PolicyRuleSuggestion_source_check" CHECK ("source" IN ('disposition', 'enrichment', 'exclusion', 'exclusion_kept'));
