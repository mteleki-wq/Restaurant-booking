-- Applied 15 Dec 2026: record every opt-out, not only addresses already in crm_prospects.
CREATE OR REPLACE FUNCTION public.prospect_unsubscribe(p_email text)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare e text := lower(btrim(coalesce(p_email,'')));
begin
  if e = '' or position('@' in e) < 2 or length(e) > 320 or e ~ '\s' then
    return true;
  end if;
  insert into email_optouts (venue, email, source)
  values ('webescapade', e, 'prospect unsubscribe page')
  on conflict do nothing;
  return true;
end $function$;
