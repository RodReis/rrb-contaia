-- SPEC-047 §§3–5: período explícito e imutável, nunca inferido do exercício.
ALTER TABLE app.company_reference_mapping
  ADD COLUMN period_start date,
  ADD COLUMN period_end date,
  ADD COLUMN event_date date;

ALTER TABLE app.company_reference_mapping ADD CONSTRAINT reference_mapping_special_period CHECK (
  (special_situation IS NULL AND period_start IS NULL AND period_end IS NULL AND event_date IS NULL)
  OR (special_situation IS NOT NULL AND period_start IS NOT NULL AND period_end IS NOT NULL AND event_date IS NOT NULL
    AND extract(year FROM period_start)=calendar_year AND extract(year FROM period_end)=calendar_year
    AND extract(year FROM event_date)=calendar_year AND period_start<=period_end AND period_end=event_date)
);

CREATE FUNCTION app.reference_mapping_period_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.period_start,NEW.period_end,NEW.event_date)
    IS DISTINCT FROM (OLD.period_start,OLD.period_end,OLD.event_date) THEN
    RAISE EXCEPTION 'REFERENCE_MAPPING_PERIOD_IMMUTABLE' USING ERRCODE='restrict_violation';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER reference_mapping_period_immutable BEFORE UPDATE ON app.company_reference_mapping
  FOR EACH ROW EXECUTE FUNCTION app.reference_mapping_period_immutable();

-- Mesmo arquivo bruto e mesmas contas de PJ em Geral; nova curadoria, sem alterar o pacote 2025.
-- Manual ECF leiaute 12 (julho/2026), registro 0000, pp.64–68:
-- códigos 1–6 encerram o período na data do evento. Não extrapola para os códigos 7–9.
INSERT INTO app.reference_accounting_package
  (id,authority,source_document,source_url,layout,revision,covered_calendar_years,
   covered_special_situations,downloaded_at,source_sha256,canonical_sha256,status)
SELECT 'ecf-12-2026-09-24-lp-pj-geral-special-2026',authority,source_document,source_url,layout,
  '2026-09-24 / curadoria especial 1',ARRAY[]::integer[],
  (SELECT jsonb_agg(jsonb_build_object('year',2026,'code',code::text,
    'validFrom','2026-01-01','validTo','2026-12-31','periodEndRule','EVENT_DATE') ORDER BY code)
    FROM generate_series(1,6) code),
  downloaded_at,source_sha256,canonical_sha256,'AVAILABLE'
FROM app.reference_accounting_package WHERE id='ecf-12-2026-09-24-lp-pj-geral';

INSERT INTO app.reference_accounting_account
  (package_id,code,description,source_nature,normal_balance,parent_code,valid_from,valid_to,status,account_type)
SELECT 'ecf-12-2026-09-24-lp-pj-geral-special-2026',code,description,source_nature,normal_balance,
  parent_code,valid_from,valid_to,status,account_type
FROM app.reference_accounting_account WHERE package_id='ecf-12-2026-09-24-lp-pj-geral';
