import React, { useState } from 'react';
import * as stylex from './stylex';
import { colors } from './tokens.stylex';
import Header from './components/layout/Header';
import Sidebar from './components/layout/Sidebar';
import InfrastructureGraph from './components/InfrastructureGraph';
import { useInfrastructure } from './hooks/useInfrastructure';

const App: React.FC = () => {
  const [activeView, setActiveView] = useState('topology');
  const {
    nodes,
    edges,
    healthStatus,
    stats,
    isLoading,
    lastChecked,
    refresh,
    restartService,
    stopService,
  } = useInfrastructure();

  const overallStatus = healthStatus?.overall || 'unhealthy';

  return (
    <div {...stylex.props(styles.app)}>
      <Header
        overallStatus={overallStatus}
        lastChecked={lastChecked ?? undefined}
        onRefresh={refresh}
        isRefreshing={isLoading}
      />
      <div {...stylex.props(styles.main)}>
        <Sidebar
          stats={stats ?? undefined}
          activeView={activeView}
          onViewChange={setActiveView}
        />
        <main {...stylex.props(styles.content)}>
          {activeView === 'topology' && (
            <InfrastructureGraph
              infraNodes={nodes}
              infraEdges={edges}
              onRestart={restartService}
              onStop={stopService}
            />
          )}
          {activeView === 'services' && (
            <ServicesList nodes={nodes} onRestart={restartService} onStop={stopService} />
          )}
          {activeView === 'logs' && <LogsView />}
          {activeView === 'history' && <HistoryView />}
          {activeView === 'settings' && <SettingsView />}
        </main>
      </div>
    </div>
  );
};

// Placeholder views
const ServicesList: React.FC<{
  nodes: ReturnType<typeof useInfrastructure>['nodes'];
  onRestart: (id: string) => void;
  onStop: (id: string) => void;
}> = ({ nodes, onRestart: _onRestart, onStop: _onStop }) => (
  <div {...stylex.props(styles.viewContainer)}>
    <h2 {...stylex.props(styles.viewTitle)}>Services</h2>
    <div {...stylex.props(styles.servicesList)}>
      {nodes.map((node) => (
        <div key={node.id} {...stylex.props(styles.serviceCard)}>
          <div {...stylex.props(styles.serviceHeader)}>
            <span {...stylex.props(styles.serviceName)}>{node.name}</span>
            <span
              {...stylex.props(
                styles.statusDot,
                node.status === 'online' && styles.statusOnline,
                node.status === 'offline' && styles.statusOffline,
                node.status === 'degraded' && styles.statusDegraded
              )}
            />
          </div>
          <p {...stylex.props(styles.serviceDescription)}>{node.description}</p>
          <div {...stylex.props(styles.serviceFooter)}>
            <span {...stylex.props(styles.serviceEnv)}>{node.environment}</span>
            {node.latency && (
              <span {...stylex.props(styles.serviceLatency)}>{node.latency}ms</span>
            )}
          </div>
        </div>
      ))}
    </div>
  </div>
);

const LogsView: React.FC = () => (
  <div {...stylex.props(styles.viewContainer)}>
    <h2 {...stylex.props(styles.viewTitle)}>Logs</h2>
    <p {...stylex.props(styles.placeholder)}>Log streaming coming soon...</p>
  </div>
);

const HistoryView: React.FC = () => (
  <div {...stylex.props(styles.viewContainer)}>
    <h2 {...stylex.props(styles.viewTitle)}>Deployment History</h2>
    <p {...stylex.props(styles.placeholder)}>Deployment history coming soon...</p>
  </div>
);

const SettingsView: React.FC = () => (
  <div {...stylex.props(styles.viewContainer)}>
    <h2 {...stylex.props(styles.viewTitle)}>Settings</h2>
    <p {...stylex.props(styles.placeholder)}>Settings panel coming soon...</p>
  </div>
);

const styles = stylex.create({
  app: {
    display: 'flex',
    flexDirection: 'column',
    height: '100vh',
    backgroundColor: colors.bgMain,
    color: colors.neutral50,
  },
  main: {
    display: 'flex',
    flex: '1',
    overflow: 'hidden',
  },
  content: {
    flex: '1',
    overflow: 'hidden',
  },
  viewContainer: {
    padding: '24px',
    height: '100%',
    overflow: 'auto',
  },
  viewTitle: {
    fontSize: '20px',
    fontWeight: '600',
    color: colors.neutral100,
    marginBottom: '24px',
  },
  placeholder: {
    color: colors.neutral500,
    fontSize: '14px',
  },
  servicesList: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: '16px',
  },
  serviceCard: {
    backgroundColor: colors.bgCard,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.border,
    borderRadius: '8px',
    padding: '16px',
  },
  serviceHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '8px',
  },
  serviceName: {
    fontSize: '14px',
    fontWeight: '600',
    color: colors.neutral100,
  },
  statusDot: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: colors.neutral600,
  },
  statusOnline: {
    backgroundColor: colors.success,
  },
  statusOffline: {
    backgroundColor: colors.error,
  },
  statusDegraded: {
    backgroundColor: colors.warning,
  },
  serviceDescription: {
    fontSize: '12px',
    color: colors.neutral400,
    marginBottom: '12px',
    lineHeight: '1.4',
  },
  serviceFooter: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  serviceEnv: {
    fontSize: '10px',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: colors.neutral500,
    backgroundColor: colors.bgElevated,
    padding: '2px 6px',
    borderRadius: '4px',
  },
  serviceLatency: {
    fontSize: '11px',
    fontFamily: "'JetBrains Mono', monospace",
    color: colors.neutral400,
  },
});

export default App;
