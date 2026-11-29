-- Descarte explícito preserva o rascunho e seus eventos para auditoria.
ALTER TABLE app.company_reference_mapping ADD COLUMN discarded_at timestamptz;

CREATE OR REPLACE FUNCTION app.reference_mapping_discard_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.discarded_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'REFERENCE_MAPPING_DISCARDED_IMMUTABLE' USING ERRCODE='restrict_violation';
  END IF;
  IF NEW.discarded_at IS DISTINCT FROM OLD.discarded_at
    AND (OLD.status <> 'DRAFT' OR OLD.discarded_at IS NOT NULL OR NEW.discarded_at IS NULL
      OR NEW.status <> 'DRAFT' OR NEW.revision <> OLD.revision + 1) THEN
    RAISE EXCEPTION 'REFERENCE_MAPPING_INVALID_DISCARD' USING ERRCODE='restrict_violation';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER zzz_company_reference_mapping_discard_guard BEFORE UPDATE ON app.company_reference_mapping
FOR EACH ROW EXECUTE FUNCTION app.reference_mapping_discard_guard();

CREATE OR REPLACE FUNCTION app.reference_mapping_child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_id uuid; v_tenant uuid; v_company uuid; v_status text; v_discarded_at timestamptz;
BEGIN
  v_id:=CASE WHEN TG_OP='DELETE' THEN OLD.mapping_id ELSE NEW.mapping_id END;
  v_tenant:=CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
  v_company:=CASE WHEN TG_OP='DELETE' THEN OLD.company_id ELSE NEW.company_id END;
  SELECT status,discarded_at INTO v_status,v_discarded_at FROM app.company_reference_mapping
    WHERE id=v_id AND tenant_id=v_tenant AND company_id=v_company;
  IF v_status IS NULL THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
  IF v_status IS DISTINCT FROM 'DRAFT' OR v_discarded_at IS NOT NULL THEN
    RAISE EXCEPTION 'REFERENCE_MAPPING_PUBLISHED_IMMUTABLE' USING ERRCODE='restrict_violation';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END; $$;
