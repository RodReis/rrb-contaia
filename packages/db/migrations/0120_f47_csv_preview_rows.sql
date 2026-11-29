-- A prévia conserva o lote normalizado para aplicar exatamente o arquivo validado.
ALTER TABLE app.company_reference_mapping_import
  ADD COLUMN rows jsonb NOT NULL DEFAULT '[]'::jsonb;
