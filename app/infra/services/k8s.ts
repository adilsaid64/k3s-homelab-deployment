import * as k8s from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';
import { KubePrometheusStack } from '../components/k8s/KubePrometheusStack';
import { Excalidraw } from '../components/k8s/Excalidraw';
import { Homepage } from '../components/k8s/Homepage';
import { HomeAssistant } from '../components/k8s/HomeAssistant';
import { MinioStack } from '../components/k8s/minio';
import { LokiStack } from '../components/k8s/loki';
import { AlloyStack } from '../components/k8s/alloy';
import { TempoStack } from '../components/k8s/tempo';
import { EmqxStack } from '../components/k8s/emqx';
import { clusterReady, k8sProvider } from './kubeconfig';
import { homepageProxmoxUser } from './proxmox';

const k8sDependsOn = [clusterReady];

if (!process.env.GRAFANA_ADMIN_PASSWORD) {
  throw new Error('GRAFANA_ADMIN_PASSWORD must be set in .env');
}

export const emqx = new EmqxStack(
  'emqx',
  {
    provider: k8sProvider,
    namespace: 'mqtt',
    allowAnonymous: true,
    dashboardIngress: {
      host: 'emqx.k3s.local',
      className: 'traefik',
    },
    // ServiceMonitor needs Prometheus Operator CRDs from kube-prometheus-stack.
    createServiceMonitor: false,
  },
  { dependsOn: k8sDependsOn },
);

export const loki = new LokiStack(
  'loki',
  {
    provider: k8sProvider,
    namespace: 'loki',
    retention: '72h',
    ingress: {
      host: 'loki.k3s.local',
      className: 'traefik',
    },
  },
  { dependsOn: k8sDependsOn },
);

export const alloy = new AlloyStack(
  'alloy',
  {
    provider: k8sProvider,
    namespace: 'alloy',
    lokiPushUrl: 'http://loki-gateway.loki.svc.cluster.local/loki/api/v1/push',
  },
  { dependsOn: [...k8sDependsOn, loki] },
);

export const tempo = new TempoStack(
  'tempo',
  {
    provider: k8sProvider,
    namespace: 'tempo',
    retention: '48h',
    ingress: {
      host: 'tempo.k3s.local',
      className: 'traefik',
    },
  },
  { dependsOn: k8sDependsOn },
);

export const excalidraw = new Excalidraw(
  'excalidraw',
  {
    provider: k8sProvider,
    namespace: 'exclaidraw',
    ingress: {
      enabled: true,
      host: 'draw.k3s.local',
      className: 'traefik',
    },
    pod: {
      resources: {
        requests: {
          cpu: '50m',
          memory: '64Mi',
        },
        limits: {
          cpu: '200m',
          memory: '128Mi',
        },
      },
    },
  },
  { dependsOn: k8sDependsOn },
);

export const homepage = new Homepage(
  'homepage',
  {
    provider: k8sProvider,
    namespace: 'homepage',
    ingress: {
      enabled: true,
      host: 'home.k3s.local',
      className: 'traefik',
    },
    pod: {
      resources: {
        requests: {
          cpu: '50m',
          memory: '64Mi',
        },
        limits: {
          cpu: '200m',
          memory: '128Mi',
        },
      },
    },
    proxmox: {
      url: (process.env.PROXMOX_VE_ENDPOINT ?? 'https://192.168.8.231:8006').replace(/\/$/, ''),
      nodeName: 'pve',
      tokenId: homepageProxmoxUser.tokenId,
      tokenSecret: homepageProxmoxUser.tokenSecret,
      insecure: process.env.PROXMOX_VE_INSECURE === 'true',
    },
  },
  { dependsOn: [...k8sDependsOn, homepageProxmoxUser] },
);

export const homeAssistant = new HomeAssistant(
  'home-assistant',
  {
    provider: k8sProvider,
    namespace: 'home-assistant',
    ingress: {
      enabled: true,
      host: 'ha.k3s.local',
      className: 'traefik',
    },
    pod: {
      resources: {
        requests: {
          cpu: '100m',
          memory: '512Mi',
        },
        limits: {
          cpu: '1',
          memory: '1Gi',
        },
      },
    },
  },
  { dependsOn: k8sDependsOn },
);

export const minio = new MinioStack(
  'minio',
  {
    provider: k8sProvider,
    namespace: 'minio',
    rootUser: process.env.MINIO_ROOT_USER ?? 'minio',
    rootPassword: pulumi.secret(process.env.MINIO_ROOT_PASSWORD ?? 'Password1234!'),
    ingress: {
      host: 'minio.k3s.local',
      className: 'traefik',
    },
  },
  { dependsOn: k8sDependsOn },
);

const mqttDashboard = JSON.stringify({
  annotations: { list: [] },
  editable: true,
  fiscalYearStartMonth: 0,
  graphTooltip: 0,
  id: null,
  links: [],
  panels: [
    {
      title: 'MQTT messages received',
      type: 'timeseries',
      gridPos: { h: 8, w: 12, x: 0, y: 0 },
      datasource: { type: 'prometheus', uid: 'prometheus' },
      targets: [
        {
          expr: 'sum(rate(mqtt_message_total[1m]))',
          legendFormat: 'msg/s',
          refId: 'A',
        },
      ],
    },
    {
      title: 'MQTT messages by topic',
      type: 'timeseries',
      gridPos: { h: 8, w: 12, x: 12, y: 0 },
      datasource: { type: 'prometheus', uid: 'prometheus' },
      targets: [
        {
          expr: 'sum by (topic) (rate(mqtt_message_total[1m]))',
          legendFormat: '{{topic}}',
          refId: 'A',
        },
      ],
    },
    {
      title: 'Recent logs (Loki)',
      type: 'logs',
      gridPos: { h: 10, w: 24, x: 0, y: 8 },
      datasource: { type: 'loki', uid: 'loki' },
      targets: [
        {
          expr: '{namespace=~".+"}',
          refId: 'A',
        },
      ],
    },
  ],
  schemaVersion: 39,
  tags: ['mqtt', 'homelab'],
  templating: { list: [] },
  time: { from: 'now-15m', to: 'now' },
  timezone: 'browser',
  title: 'MQTT & Logs',
  uid: 'mqtt-logs',
  version: 1,
});

export const kubePromStack = new KubePrometheusStack(
  'monitoring-stack',
  {
    provider: k8sProvider,
    namespace: 'monitoring',

    grafana: {
      enabled: true,
      adminUser: process.env.GRAFANA_ADMIN_USER ?? 'admin',
      adminPassword: pulumi.secret(process.env.GRAFANA_ADMIN_PASSWORD),
      plugins: ['grafana-mqtt-datasource'],
      additionalDataSources: [
        {
          name: 'Loki',
          type: 'loki',
          access: 'proxy',
          url: 'http://loki-gateway.loki.svc.cluster.local',
          uid: 'loki',
          isDefault: false,
          jsonData: {
            maxLines: 1000,
            timeout: 60,
            derivedFields: [
              {
                datasourceUid: 'tempo',
                matcherRegex: 'traceID=(\\w+)|"trace_id":"(\\w+)"',
                name: 'TraceID',
                url: '${__value.raw}',
                urlDisplayLabel: 'View Trace',
              },
            ],
          },
        },
        {
          name: 'Tempo',
          type: 'tempo',
          access: 'proxy',
          url: 'http://tempo.tempo.svc.cluster.local:3200',
          uid: 'tempo',
          isDefault: false,
          jsonData: {
            tracesToLogsV2: {
              datasourceUid: 'loki',
              spanStartTimeShift: '-1h',
              spanEndTimeShift: '1h',
              filterByTraceID: true,
              filterBySpanID: false,
            },
            tracesToMetrics: {
              datasourceUid: 'prometheus',
            },
            serviceMap: {
              datasourceUid: 'prometheus',
            },
            nodeGraph: {
              enabled: true,
            },
            lokiSearch: {
              datasourceUid: 'loki',
            },
          },
        },
        {
          name: 'MQTT',
          type: 'grafana-mqtt-datasource',
          access: 'proxy',
          uid: 'mqtt',
          jsonData: {
            uri: 'tcp://emqx.mqtt.svc.cluster.local:1883',
          },
        },
      ],
      dashboards: {
        default: {
          'mqtt-logs': {
            json: mqttDashboard,
          },
        },
      },
      ingress: {
        host: 'grafana.k3s.local',
        className: 'traefik',
      },
      pod: {
        resources: {
          requests: {
            cpu: '50m',
            memory: '128Mi',
          },
          limits: {
            cpu: '200m',
            memory: '256Mi',
          },
        },
      },
    },

    prometheus: {
      retention: '5d',
      scrapeInterval: '120s',
      pod: {
        resources: {
          requests: {
            cpu: '200m',
            memory: '512Mi',
          },
          limits: {
            cpu: '500m',
            memory: '1Gi',
          },
        },
      },
    },

    alertmanager: {
      enabled: true,
      pod: {
        resources: {
          requests: {
            cpu: '25m',
            memory: '64Mi',
          },
          limits: {
            cpu: '100m',
            memory: '128Mi',
          },
        },
      },
    },

    extraValues: {
      kubeStateMetrics: {
        resources: {
          requests: {
            cpu: '50m',
            memory: '128Mi',
          },
          limits: {
            cpu: '150m',
            memory: '256Mi',
          },
        },
      },

      prometheusOperator: {
        resources: {
          requests: {
            cpu: '50m',
            memory: '128Mi',
          },
          limits: {
            cpu: '200m',
            memory: '256Mi',
          },
        },
      },

      nodeExporter: {
        resources: {
          requests: {
            cpu: '10m',
            memory: '32Mi',
          },
          limits: {
            cpu: '50m',
            memory: '64Mi',
          },
        },
      },
    },
  },
  { dependsOn: [...k8sDependsOn, loki, tempo, emqx] },
);

// Scrape MQTT exporter once Prometheus Operator CRDs exist.
new k8s.apiextensions.CustomResource(
  'emqx-exporter-servicemonitor',
  {
    apiVersion: 'monitoring.coreos.com/v1',
    kind: 'ServiceMonitor',
    metadata: {
      name: 'emqx-exporter',
      namespace: 'mqtt',
      labels: {
        app: 'emqx-exporter',
        release: 'monitoring-stack',
      },
    },
    spec: {
      selector: {
        matchLabels: { app: 'emqx-exporter' },
      },
      namespaceSelector: {
        matchNames: ['mqtt'],
      },
      endpoints: [
        {
          port: 'metrics',
          interval: '30s',
          path: '/metrics',
        },
      ],
    },
  },
  { provider: k8sProvider, dependsOn: [emqx, kubePromStack] },
);
