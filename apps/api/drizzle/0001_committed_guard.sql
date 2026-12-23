-- Defence in depth (Spec 03 §5 step 8): the database itself refuses to rewrite committed history.
-- The witnesses are the real guarantee; this stops accidents and casual tampering via SQL.

CREATE FUNCTION saakshi_log_entries_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'log_entries are append-only (seq %)', OLD.seq;
  END IF;
  IF OLD.seq < (SELECT committed_size FROM log_meta WHERE id = 1) THEN
    RAISE EXCEPTION 'log entry % is committed and cannot be deleted', OLD.seq;
  END IF;
  RETURN OLD;
END
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER log_entries_guard BEFORE UPDATE OR DELETE ON log_entries
  FOR EACH ROW EXECUTE FUNCTION saakshi_log_entries_guard();
--> statement-breakpoint
CREATE FUNCTION saakshi_checkpoints_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.committed THEN
      RAISE EXCEPTION 'checkpoint % is committed and cannot be deleted', OLD.tree_size;
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.tree_size <> OLD.tree_size OR NEW.root_hash <> OLD.root_hash
     OR NEW.timestamp <> OLD.timestamp OR NEW.sequencer_sig <> OLD.sequencer_sig THEN
    RAISE EXCEPTION 'signed checkpoint % cannot be changed', OLD.tree_size;
  END IF;
  IF OLD.committed AND NOT NEW.committed THEN
    RAISE EXCEPTION 'checkpoint % cannot be uncommitted', OLD.tree_size;
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER checkpoints_guard BEFORE UPDATE OR DELETE ON checkpoints
  FOR EACH ROW EXECUTE FUNCTION saakshi_checkpoints_guard();
--> statement-breakpoint
CREATE FUNCTION saakshi_log_meta_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'log_meta cannot be deleted';
  END IF;
  IF NEW.committed_size < OLD.committed_size OR NEW.log_id <> OLD.log_id THEN
    RAISE EXCEPTION 'committed_size can only grow and log_id never changes';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER log_meta_guard BEFORE UPDATE OR DELETE ON log_meta
  FOR EACH ROW EXECUTE FUNCTION saakshi_log_meta_guard();
