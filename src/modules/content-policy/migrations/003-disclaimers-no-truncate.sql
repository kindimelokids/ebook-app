-- Append-only also against truncate (a statement-level trigger: truncate has no row trigger). The table owner can still disable triggers.
create trigger policy_disclaimers_no_truncate before truncate on policy_disclaimers
  for each statement execute function policy_disclaimers_append_only();
