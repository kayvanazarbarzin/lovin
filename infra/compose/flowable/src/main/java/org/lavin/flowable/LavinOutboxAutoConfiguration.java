package org.lavin.flowable;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.flowable.common.engine.api.delegate.event.FlowableEventListener;
import org.flowable.spring.SpringProcessEngineConfiguration;
import org.flowable.spring.boot.EngineConfigurationConfigurer;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Bean;

/** Registers the outbox listener and creates `lavin_outbox` before the engine starts. */
@AutoConfiguration
public class LavinOutboxAutoConfiguration {

    @Bean
    public EngineConfigurationConfigurer<SpringProcessEngineConfiguration> lavinOutboxConfigurer() {
        return configuration -> {
            try (Connection connection = configuration.getDataSource().getConnection();
                    Statement statement = connection.createStatement()) {
                statement.execute(OutboxEventListener.TABLE_DDL);
                // Columns added after the first release; existing tables get them too.
                for (String column : new String[] {"team_id", "related_type", "related_id", "business_unit_id", "assignee"}) {
                    statement.execute("ALTER TABLE lavin_outbox ADD COLUMN IF NOT EXISTS " + column + " text");
                }
            } catch (SQLException error) {
                throw new IllegalStateException("lavin_outbox setup failed", error);
            }
            List<FlowableEventListener> listeners = configuration.getEventListeners() == null
                    ? new ArrayList<>() : new ArrayList<>(configuration.getEventListeners());
            listeners.add(new OutboxEventListener());
            configuration.setEventListeners(listeners);
        };
    }
}
