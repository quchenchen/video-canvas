CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_canvas_collab_events_redo
    ON canvas_collaboration_events (canvas_id, epoch, actor_id)
    WHERE undo->>'direction' = 'redo';
