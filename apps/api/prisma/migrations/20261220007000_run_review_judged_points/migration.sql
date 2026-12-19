-- 20 Dec 2026: a judge disagreement reaches the assigned SME as a "judged point" item of a review batch; the SME
-- decides met or not met (coordinator's decision, carrying out the owner's: judged parts are settled by the SME).
ALTER TABLE "RunReviewDecision" DROP CONSTRAINT "RunReviewDecision_decision_check";
ALTER TABLE "RunReviewDecision" ADD CONSTRAINT "RunReviewDecision_decision_check" CHECK ("decision" IN ('agent_failure', 'task_correction', 'rubric_correction', 'grader_wrong', 'environment_wrong', 'cannot_assess', 'met', 'not_met'));
ALTER TABLE "RunReviewDecision" DROP CONSTRAINT "RunReviewDecision_verdict_check";
ALTER TABLE "RunReviewDecision" ADD CONSTRAINT "RunReviewDecision_verdict_check" CHECK ("verdict" IS NULL OR "verdict" IN ('accept', 'dispute', 'cannot_assess', 'met', 'not_met'));
