-- SPEC-047 §§5,7,9: não mover filhos de versões publicadas para um rascunho
-- nem trocar o lote normalizado depois da prévia.
CREATE FUNCTION app.reference_mapping_child_parent_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.mapping_id IS DISTINCT FROM OLD.mapping_id THEN
    RAISE EXCEPTION 'REFERENCE_MAPPING_PARENT_IMMUTABLE' USING ERRCODE='restrict_violation';
  END IF;
  RETURN NEW;
END; $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY[
    'company_reference_mapping_entry',
    'company_reference_mapping_center_snapshot',
    'company_reference_mapping_import'
  ] LOOP
    EXECUTE format('CREATE TRIGGER reference_mapping_parent_immutable BEFORE UPDATE ON app.%I
      FOR EACH ROW EXECUTE FUNCTION app.reference_mapping_child_parent_immutable()', t);
  END LOOP;
END $$;

CREATE FUNCTION app.reference_mapping_preview_rows_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rows IS DISTINCT FROM OLD.rows THEN
    RAISE EXCEPTION 'REFERENCE_MAPPING_PREVIEW_IMMUTABLE' USING ERRCODE='restrict_violation';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER reference_mapping_preview_rows_immutable BEFORE UPDATE ON app.company_reference_mapping_import
  FOR EACH ROW EXECUTE FUNCTION app.reference_mapping_preview_rows_immutable();
