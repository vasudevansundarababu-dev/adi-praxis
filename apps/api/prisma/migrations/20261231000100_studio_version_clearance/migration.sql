CREATE TABLE public.studio_version_retirements (
    client_id uuid NOT NULL,
    studio_tenant text NOT NULL,
    subject text NOT NULL,
    retirement_id uuid NOT NULL,
    seq bigint NOT NULL CHECK (seq > 0),
    retired boolean NOT NULL,
    PRIMARY KEY (client_id, studio_tenant, subject)
);

CREATE TABLE public.studio_clearance_outbox_keys (
    client_id uuid NOT NULL,
    retirement_id uuid NOT NULL,
    PRIMARY KEY (client_id, retirement_id)
);

CREATE FUNCTION public.queue_studio_version_clearance(p_client uuid) RETURNS void
LANGUAGE sql AS $$
    WITH eligible AS (
        SELECT r.client_id, r.subject, r.retirement_id
        FROM public.studio_version_retirements r
        WHERE r.client_id = p_client AND r.retired
          AND NOT EXISTS (
            SELECT 1 FROM (
                SELECT template_id FROM public."StudioTemplateRelease" a
                WHERE a.client_id = p_client AND r.subject = 'retirement:template:' || a.template_key || '@' || a.template_version
                UNION
                SELECT template_id FROM public.studio_v4_releases a
                WHERE a.client_id = p_client AND a.studio_tenant = r.studio_tenant
                  AND r.subject = 'retirement:template:' || a.template_key || '@' || a.version
            ) pin
            WHERE EXISTS (SELECT 1 FROM public."Project" p WHERE p.client_id=p_client AND p.template_id=pin.template_id)
               OR EXISTS (SELECT 1 FROM public."ProjectStudioBindingEvent" p WHERE p.client_id=p_client AND p.template_id=pin.template_id)
               OR EXISTS (SELECT 1 FROM public."ProjectValuesRevision" p WHERE p.client_id=p_client AND p.template_id=pin.template_id)
               OR EXISTS (SELECT 1 FROM public.v4_project_setup_revisions p WHERE p.template_id=pin.template_id)
          )
    ), claimed AS (
        INSERT INTO public.studio_clearance_outbox_keys (client_id, retirement_id)
        SELECT client_id, retirement_id FROM eligible ON CONFLICT DO NOTHING
        RETURNING client_id, retirement_id
    )
    INSERT INTO public."OutboxEvent" (client_id, name, aggregate_type, aggregate_id, payload, updated_at)
    SELECT client_id, 'template.studio_version_clearance', 'Template', retirement_id::text,
           jsonb_build_object('schema', 'adi.version-clearance.v1', 'source', 'authoring',
                              'subject', subject, 'retirement_id', retirement_id), now()
    FROM claimed JOIN eligible USING (client_id, retirement_id);
$$;

CREATE FUNCTION public.guard_retired_studio_project_pin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.template_id IS NOT DISTINCT FROM NEW.template_id THEN
        RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('studio-version-clearance:' || NEW.client_id, 0));
    IF EXISTS (
        SELECT 1 FROM public.studio_version_retirements r
        WHERE r.client_id = NEW.client_id AND r.retired AND (
            EXISTS (SELECT 1 FROM public."StudioTemplateRelease" a WHERE a.template_id = NEW.template_id
                    AND r.subject = 'retirement:template:' || a.template_key || '@' || a.template_version)
            OR EXISTS (SELECT 1 FROM public.studio_v4_releases a WHERE a.template_id = NEW.template_id
                       AND a.studio_tenant = r.studio_tenant
                       AND r.subject = 'retirement:template:' || a.template_key || '@' || a.version)
        )
    ) THEN
        RAISE check_violation USING CONSTRAINT = 'studio_version_retired',
            MESSAGE = 'This Studio template version is retired. Choose an active version.';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER guard_retired_studio_project_pin
BEFORE INSERT OR UPDATE OF template_id ON public."Project"
FOR EACH ROW EXECUTE FUNCTION public.guard_retired_studio_project_pin();

CREATE FUNCTION public.recheck_released_studio_project_pin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.template_id IS NOT DISTINCT FROM NEW.template_id THEN
        RETURN NULL;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('studio-version-clearance:' || OLD.client_id, 0));
    PERFORM public.queue_studio_version_clearance(OLD.client_id);
    RETURN NULL;
END $$;
CREATE TRIGGER recheck_released_studio_project_pin
AFTER DELETE OR UPDATE OF template_id ON public."Project"
FOR EACH ROW EXECUTE FUNCTION public.recheck_released_studio_project_pin();
