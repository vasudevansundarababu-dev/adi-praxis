CREATE TABLE public.rlgym_project_pin_releases (
    client_id uuid NOT NULL,
    project_id uuid NOT NULL,
    workspace text NOT NULL,
    notice jsonb NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (client_id, project_id, workspace)
);

-- The Admin command only purges cancelled projects in its tenant.
CREATE FUNCTION public.delete_cancelled_project(p_client uuid, p_project uuid, p_actor uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
DECLARE
    target public."Project"%ROWTYPE;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public."User"
        WHERE client_id = p_client AND id = p_actor AND status = 'ACTIVE' AND 'ADMIN' = ANY(roles)
    ) THEN
        RAISE insufficient_privilege USING MESSAGE = 'Only an Admin can delete a project';
    END IF;
    SELECT * INTO target FROM public."Project"
    WHERE client_id = p_client AND id = p_project FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'missing';
    ELSIF target.status <> 'CANCELLED' THEN
        RETURN 'active';
    END IF;

    -- A published project or delegated record can be pinned in RL Gym or another project.
    -- Allow deletion only when Authoring has no outstanding evidence of such a reference.
    IF EXISTS (
        SELECT 1 FROM public."BenchmarkV3Export" e
        WHERE e.client_id = p_client AND e.project_id = p_project AND NOT EXISTS (
            SELECT 1 FROM public.rlgym_project_pin_releases n
            WHERE n.client_id = e.client_id AND n.project_id = e.project_id AND n.workspace = e.workspace
              AND n.notice->>'project_id' = e.gym_project_id AND (n.notice->'export_sha256s') ? e.sha256
        )
        UNION ALL
        SELECT 1 FROM public."RlGymProjectExport" e
        WHERE e.client_id = p_client AND e.project_id = p_project AND NOT EXISTS (
            SELECT 1 FROM public.rlgym_project_pin_releases n
            WHERE n.client_id = e.client_id AND n.project_id = e.project_id AND n.workspace = e.workspace
              AND (n.notice->'export_sha256s') ? e.export_sha256
        )
        UNION ALL
        SELECT 1 FROM public."LegacyRlGymProjectExport" WHERE client_id = p_client AND project_id = p_project
        UNION ALL
        SELECT 1 FROM public."BenchmarkDelegatedReviewReference" WHERE client_id = p_client
          AND (project_id = p_project OR review_project_id = p_project)
    ) THEN
        RETURN 'exported';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public."EarningEntry" e WHERE e.client_id = p_client
          AND (e.requisition_id IN (SELECT id FROM public."Requisition" WHERE client_id = p_client AND project_id = p_project)
            OR e.source_id IN (
                SELECT id::text FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project
                UNION ALL
                SELECT id::text FROM public."ProjectAssignment" WHERE client_id = p_client AND project_id = p_project
                UNION ALL
                SELECT id::text FROM public."SmeAssignment" WHERE client_id = p_client AND project_id = p_project
            ))
        UNION ALL
        SELECT 1 FROM public."ProjectRuleSet" kept
        JOIN public."PolicyRuleVersion" v ON v.id::text = ANY(kept.rule_version_ids)
        JOIN public."PolicyRule" r ON r.id = v.rule_id AND r.client_id = kept.client_id
        WHERE kept.client_id = p_client AND kept.project_id <> p_project AND r.project_id = p_project
    ) THEN
        RETURN 'in_use';
    END IF;

    PERFORM set_config('praxis.project_delete', 'on', true);
    -- Foreign keys to kept records deliberately stay restrictive.
    DELETE FROM public."Application" WHERE client_id = p_client AND campaign_id IN (SELECT id FROM public."Campaign" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."BenchmarkCoverageApproval" WHERE client_id = p_client AND record_id IN (SELECT id FROM public."ApprovedTaskRecord" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."AuthoredTaskPackage" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."BenchmarkCoverageDraft" WHERE client_id = p_client AND task_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."BenchmarkDelegatedReviewReference" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."BenchmarkDelegatedTaskEvidence" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."BenchmarkPilotEvidence" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."BenchmarkSmeSignoff" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."BenchmarkV3ExportReceipt" WHERE client_id = p_client AND export_id IN (SELECT id FROM public."BenchmarkV3Export" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."BenchmarkV3FixtureApproval" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."CalibrationLabel" WHERE client_id = p_client AND batch_id IN (SELECT id FROM public."CalibrationBatch" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."CandidateStateEvent" WHERE client_id = p_client AND submission_id IN (SELECT id FROM public."PartnerSubmission" WHERE client_id = p_client AND requisition_id IN (SELECT id FROM public."Requisition" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."ComputedTruthDispute" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ContentEnvelope" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ConversationTurn" WHERE client_id = p_client AND session_id IN (SELECT id FROM public."ConversationSession" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project)));
    DELETE FROM public."EdgeCaseRequest" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."OnboardingAcknowledgement" WHERE client_id = p_client AND checklist_id IN (SELECT id FROM public."OnboardingChecklist" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project)));
    DELETE FROM public."QualificationScope" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."ExtractionJob" WHERE client_id = p_client AND batch_id IN (SELECT id FROM public."ExtractionBatch" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."Invite" WHERE client_id = p_client AND project_assignment_id IN (SELECT id FROM public."ProjectAssignment" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."LegacyRlGymProjectExport" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."LegacySmeNeed" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."OpportunityDocument" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."OutcomeBatchItem" WHERE client_id = p_client AND batch_id IN (SELECT id FROM public."OutcomeBatch" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."PolicyCitation" WHERE client_id = p_client AND rule_version_id IN (SELECT id FROM public."PolicyRuleVersion" WHERE client_id = p_client AND rule_id IN (SELECT id FROM public."PolicyRule" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."PolicyCoverageResult" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyLibraryExport" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyProposal" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyQualityRun" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyQuestionAnswer" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyReferenceSet" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyRuleAnnotationRevision" WHERE client_id = p_client AND rule_id IN (SELECT id FROM public."PolicyRule" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."PolicyRuleSuggestion" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectContentApproval" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectDemographicFilter" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectDesignImport" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectExportTarget" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectExtractionSetting" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectFactCatalog" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectMatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectMatchRejection" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectPolicyRequirement" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectProfile" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectReviewer" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectRuleSet" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectSectionContent" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectStudioBindingEvent" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectStudioDatasetBinding" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectValidationRun" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectValuesApproval" WHERE client_id = p_client AND revision_id IN (SELECT id FROM public."ProjectValuesRevision" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."RlGymProjectExport" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."RlGymReviewBatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."RlGymReviewDecision" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."RubricCriterionAnnotation" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."RubricTaskSources" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."RuleStudioSetupFix" WHERE project_id = p_project;
    DELETE FROM public."RunReviewAssignment" WHERE client_id = p_client AND batch_row_id IN (SELECT id FROM public."RunReviewBatch" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."RunReviewDecision" WHERE client_id = p_client AND batch_row_id IN (SELECT id FROM public."RunReviewBatch" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."SimilarityCheck" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."SmeAuthoredTask" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."SmeNeed" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."SmeNeedSend" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."SourcedPerson" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."TaskDocumentDraft" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskDraftRun" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskHoldRelease" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."TaskInterviewTurn" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskPolicyChange" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskPolicySnapshot" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskReview" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskSource" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."TaskSubmission" WHERE client_id = p_client AND task_instance_id IN (SELECT id FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."policy_fact_maps" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."policy_library_imports" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."project_demographics_revisions" WHERE project_id = p_project;
    DELETE FROM public."setup_send_backs" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."tool_requests" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."v4_project_setup_briefs" WHERE project_id = p_project;
    DELETE FROM public."v4_project_setup_revisions" WHERE project_id = p_project;
    DELETE FROM public."v4_project_wording_revisions" WHERE project_id = p_project;
    DELETE FROM public."v4_setup_proposals" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."Campaign" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ApprovedTaskRecord" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."BenchmarkV3Export" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."CalibrationItem" WHERE batch_id IN (SELECT id FROM public."CalibrationBatch" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."PartnerSubmission" WHERE client_id = p_client AND requisition_id IN (SELECT id FROM public."Requisition" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."ConversationSession" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."OnboardingChecklist" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."SelectionDecision" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."ExtractionBatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."OutcomeBatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyDocumentVersion" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyRuleVersion" WHERE client_id = p_client AND rule_id IN (SELECT id FROM public."PolicyRule" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."ProjectValuesRevision" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."RunReviewBatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."StudioDeployment" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."TaskInstance" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."CalibrationBatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."Requisition" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."SuitabilityAssessment" WHERE client_id = p_client AND enrollment_id IN (SELECT id FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project));
    DELETE FROM public."PolicyDocument" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."PolicyRule" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."CoverageSlot" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."ProjectAssignment" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."TaskInputBatch" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."SmeAssignment" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."Enrollment" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."OpportunityVersion" WHERE client_id = p_client AND opportunity_id IN (SELECT id FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project);
    DELETE FROM public."Opportunity" WHERE client_id = p_client AND project_id = p_project;
    DELETE FROM public."Project" WHERE client_id = p_client AND id = p_project;

    PERFORM set_config('praxis.project_delete', 'off', true);
    RETURN 'deleted';
END $$;
REVOKE ALL ON FUNCTION public.delete_cancelled_project(uuid, uuid, uuid) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'praxis_app') THEN
        GRANT SELECT, INSERT ON public.rlgym_project_pin_releases TO praxis_app;
        GRANT EXECUTE ON FUNCTION public.delete_cancelled_project(uuid, uuid, uuid) TO praxis_app;
    END IF;
END $$;

CREATE FUNCTION public.in_cancelled_project_delete() RETURNS boolean
LANGUAGE sql STABLE SET search_path TO pg_catalog AS $$
    SELECT current_setting('praxis.project_delete', true) = 'on'
       AND current_user = pg_get_userbyid((SELECT proowner FROM pg_proc
           WHERE oid = 'public.delete_cancelled_project(uuid, uuid, uuid)'::regprocedure))
$$;

CREATE OR REPLACE FUNCTION public.authoring_setup_sme_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = ANY (ARRAY[
        'public."policy_library_imports"'::regclass,
        'public."v4_project_setup_briefs"'::regclass
    ]::oid[]) THEN
        RETURN OLD;
    END IF;
  RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: % on % is not allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$function$;

CREATE OR REPLACE FUNCTION public.policy_proposal_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."PolicyProposal"'::regclass THEN
        RETURN OLD;
    END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PolicyProposal rows cannot be deleted';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'PolicyProposal % is decided and cannot change', OLD.id;
  END IF;
  IF NEW.sha256 IS DISTINCT FROM OLD.sha256 OR NEW.storage_key IS DISTINCT FROM OLD.storage_key
     OR NEW.text_storage_key IS DISTINCT FROM OLD.text_storage_key OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.file_name IS DISTINCT FROM OLD.file_name OR NEW.sme_user_id IS DISTINCT FROM OLD.sme_user_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    RAISE EXCEPTION 'PolicyProposal % file and owner are immutable', OLD.id;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.praxis_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = ANY (ARRAY[
        'public."ApprovedTaskRecord"'::regclass,
        'public."AuthoredTaskPackage"'::regclass,
        'public."BenchmarkCoverageApproval"'::regclass,
        'public."BenchmarkDelegatedReviewReference"'::regclass,
        'public."BenchmarkDelegatedTaskEvidence"'::regclass,
        'public."BenchmarkPilotEvidence"'::regclass,
        'public."BenchmarkSmeSignoff"'::regclass,
        'public."BenchmarkV3Export"'::regclass,
        'public."BenchmarkV3ExportReceipt"'::regclass,
        'public."BenchmarkV3FixtureApproval"'::regclass,
        'public."CalibrationBatch"'::regclass,
        'public."CalibrationItem"'::regclass,
        'public."CalibrationLabel"'::regclass,
        'public."CandidateStateEvent"'::regclass,
        'public."ComputedTruthDispute"'::regclass,
        'public."ContentEnvelope"'::regclass,
        'public."EdgeCaseRequest"'::regclass,
        'public."LegacyRlGymProjectExport"'::regclass,
        'public."LegacySmeNeed"'::regclass,
        'public."PolicyCoverageResult"'::regclass,
        'public."PolicyDocumentVersion"'::regclass,
        'public."PolicyLibraryExport"'::regclass,
        'public."PolicyQualityRun"'::regclass,
        'public."PolicyQuestionAnswer"'::regclass,
        'public."PolicyReferenceSet"'::regclass,
        'public."PolicyRuleAnnotationRevision"'::regclass,
        'public."PolicyRuleSuggestion"'::regclass,
        'public."ProjectContentApproval"'::regclass,
        'public."ProjectDesignImport"'::regclass,
        'public."ProjectExportTarget"'::regclass,
        'public."ProjectFactCatalog"'::regclass,
        'public."ProjectProfile"'::regclass,
        'public."ProjectRuleSet"'::regclass,
        'public."ProjectSectionContent"'::regclass,
        'public."ProjectStudioBindingEvent"'::regclass,
        'public."ProjectStudioDatasetBinding"'::regclass,
        'public."ProjectValidationRun"'::regclass,
        'public."ProjectValuesApproval"'::regclass,
        'public."ProjectValuesRevision"'::regclass,
        'public."RlGymProjectExport"'::regclass,
        'public."RlGymReviewBatch"'::regclass,
        'public."RlGymReviewDecision"'::regclass,
        'public."RubricCriterionAnnotation"'::regclass,
        'public."RubricTaskSources"'::regclass,
        'public."RunReviewAssignment"'::regclass,
        'public."RunReviewBatch"'::regclass,
        'public."RunReviewDecision"'::regclass,
        'public."SelectionDecision"'::regclass,
        'public."SmeNeedSend"'::regclass,
        'public."TaskHoldRelease"'::regclass,
        'public."TaskPolicySnapshot"'::regclass,
        'public."TaskReview"'::regclass
    ]::oid[]) THEN
        RETURN OLD;
    END IF;
  RAISE EXCEPTION 'append-only table "%": % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END;
$function$;

CREATE OR REPLACE FUNCTION public.praxis_policy_citation_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE st text;
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."PolicyCitation"'::regclass THEN
        RETURN OLD;
    END IF;
  SELECT "state" INTO st FROM "PolicyRuleVersion" WHERE "id" = COALESCE(OLD."rule_version_id", NEW."rule_version_id");
  IF st IN ('REVIEWED', 'EXCLUDED') THEN
    RAISE EXCEPTION 'citations of a % rule version are immutable', st USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $function$;

CREATE OR REPLACE FUNCTION public.praxis_policy_rule_version_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."PolicyRuleVersion"'::regclass THEN
        RETURN OLD;
    END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."state" IN ('REVIEWED', 'EXCLUDED') THEN
      RAISE EXCEPTION 'PolicyRuleVersion % is % and cannot be deleted', OLD."id", OLD."state" USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."state" IN ('REVIEWED', 'EXCLUDED') THEN
    RAISE EXCEPTION 'PolicyRuleVersion % is % and immutable', OLD."id", OLD."state" USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.project_demographics_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."project_demographics_revisions"'::regclass THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Project demographics history is append-only';
END
$function$;

CREATE OR REPLACE FUNCTION public.refuse_rule_studio_setup_fix_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."RuleStudioSetupFix"'::regclass THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Rule Studio Setup fix requests are append-only';
END;
$function$;

CREATE OR REPLACE FUNCTION public.setup_send_backs_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."setup_send_backs"'::regclass THEN
        RETURN OLD;
    END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: DELETE on setup_send_backs' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.send_back_id IS DISTINCT FROM OLD.send_back_id OR NEW.export_sha256 IS DISTINCT FROM OLD.export_sha256
     OR NEW.requested_by_name IS DISTINCT FROM OLD.requested_by_name OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.items IS DISTINCT FROM OLD.items OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: a send-back''s words never change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'ADDRESSED' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: an addressed send-back stays addressed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.tool_requests_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = 'public."tool_requests"'::regclass THEN
        RETURN OLD;
    END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: DELETE on tool_requests' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.need IS DISTINCT FROM OLD.need OR NEW.task_instance_id IS DISTINCT FROM OLD.task_instance_id OR NEW.sme_user_id IS DISTINCT FROM OLD.sme_user_id THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: a tool request''s words never change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'PENDING' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: a decided tool request stays decided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.v4_project_history_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete()
       AND TG_RELID = ANY (ARRAY[
        'public."v4_project_setup_revisions"'::regclass,
        'public."v4_project_wording_revisions"'::regclass
    ]::oid[]) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'V4 project setup and wording history is append-only';
END
$function$;
