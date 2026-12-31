-- SPEC-010 anti-drift reconhece gatilhos terminados em _scope e exige índice
-- completo com company_id como primeira coluna nas tabelas empresariais.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY[
    'company_reference_mapping',
    'company_reference_mapping_entry',
    'company_reference_mapping_center_snapshot',
    'company_reference_mapping_import',
    'company_reference_mapping_event'
  ] LOOP
    EXECUTE format('ALTER TRIGGER %I ON app.%I RENAME TO %I',
      'aaa_' || t || '_scope_guard', t, t || '_scope');
    EXECUTE format('CREATE INDEX %I ON app.%I(company_id,tenant_id)',
      t || '_company_first_idx', t);
  END LOOP;
END $$;
