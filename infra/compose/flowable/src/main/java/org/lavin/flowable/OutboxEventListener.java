package org.lavin.flowable;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.flowable.common.engine.api.delegate.event.FlowableEngineEvent;
import org.flowable.common.engine.api.delegate.event.FlowableEngineEventType;
import org.flowable.common.engine.api.delegate.event.FlowableEntityEvent;
import org.flowable.common.engine.api.delegate.event.FlowableEvent;
import org.flowable.common.engine.api.delegate.event.FlowableEventListener;
import org.flowable.common.engine.impl.context.Context;
import org.flowable.common.engine.impl.db.DbSqlSession;

import org.flowable.engine.impl.persistence.entity.ExecutionEntity;
import org.flowable.engine.impl.util.CommandContextUtil;
import org.flowable.task.api.Task;

/**
 * ADR-002 §5 event bridge: writes selected engine events to `lavin_outbox` through the engine's own
 * JDBC connection, so the row commits or rolls back with the Flowable transaction. A Lavin relay
 * copies rows to `evnt.outbox`. Failing to write fails the engine command (no silent loss).
 */
public class OutboxEventListener implements FlowableEventListener {

    private static final Map<FlowableEngineEventType, String> TYPES = Map.of(
            FlowableEngineEventType.TASK_CREATED, "bpm.task.created.v1",
            FlowableEngineEventType.TASK_ASSIGNED, "bpm.task.assigned.v1",
            FlowableEngineEventType.TASK_COMPLETED, "bpm.task.completed.v1",
            FlowableEngineEventType.PROCESS_COMPLETED, "bpm.process.completed.v1",
            FlowableEngineEventType.TIMER_FIRED, "bpm.timer.fired.v1");

    static final String TABLE_DDL = "CREATE TABLE IF NOT EXISTS lavin_outbox ("
            + " id uuid PRIMARY KEY, event_type text NOT NULL, process_instance_id text,"
            + " process_definition_id text, task_id text, task_key text, task_name text,"
            + " occurred_at timestamptz NOT NULL, relayed_at timestamptz,"
            + " team_id text, related_type text, related_id text, business_unit_id text, assignee text)";

    /** Process variables that carry Lavin routing context into every event (set at process start). */
    static final String[] CONTEXT = {"lavinTeamId", "lavinRelatedType", "lavinRelatedId", "lavinBusinessUnitId"};

    @Override
    public void onEvent(FlowableEvent event) {
        if (!(event.getType() instanceof FlowableEngineEventType type) || !TYPES.containsKey(type)) {
            return;
        }
        if (!(event instanceof FlowableEngineEvent engineEvent)) {
            return;
        }
        Task task = event instanceof FlowableEntityEvent entity && entity.getEntity() instanceof Task t ? t : null;
        String[] context = contextOf(engineEvent.getProcessInstanceId());
        Connection connection = Context.getCommandContext().getSession(DbSqlSession.class).getSqlSession().getConnection();
        try (PreparedStatement insert = connection.prepareStatement(
                "INSERT INTO lavin_outbox (id, event_type, process_instance_id, process_definition_id, task_id,"
                        + " task_key, task_name, occurred_at, team_id, related_type, related_id, business_unit_id,"
                        + " assignee) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")) {
            insert.setObject(1, UUID.randomUUID());
            insert.setString(2, TYPES.get(type));
            insert.setString(3, engineEvent.getProcessInstanceId());
            insert.setString(4, engineEvent.getProcessDefinitionId());
            insert.setString(5, task == null ? null : task.getId());
            insert.setString(6, task == null ? null : task.getTaskDefinitionKey());
            insert.setString(7, task == null ? null : task.getName());
            insert.setTimestamp(8, Timestamp.from(Instant.now()));
            insert.setString(9, context[0]);
            insert.setString(10, context[1]);
            insert.setString(11, context[2]);
            insert.setString(12, context[3]);
            // TASK_CREATED fires after the task's assignee expression was resolved.
            insert.setString(13, task == null ? null : task.getAssignee());
            insert.executeUpdate();
        } catch (SQLException error) {
            throw new IllegalStateException("lavin_outbox write failed", error);
        }
    }

    private static String[] contextOf(String processInstanceId) {
        String[] values = new String[CONTEXT.length];
        if (processInstanceId == null) {
            return values;
        }
        ExecutionEntity execution = CommandContextUtil.getExecutionEntityManager().findById(processInstanceId);
        for (int index = 0; execution != null && index < CONTEXT.length; index++) {
            Object value = execution.getVariable(CONTEXT[index]);
            values[index] = value == null ? null : value.toString();
        }
        return values;
    }

    @Override
    public boolean isFailOnException() {
        return true;
    }

    @Override
    public boolean isFireOnTransactionLifecycleEvent() {
        return false;
    }

    @Override
    public String getOnTransaction() {
        return null;
    }
}
