import * as k8s from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';

export interface HomeAssistantIngressArgs {
  enabled?: boolean;
  host: string;
  className?: string;
  tlsSecretName?: string;
  annotations?: Record<string, string>;
}

export interface PodPlacementArgs {
  nodeSelector?: Record<string, string>;
  tolerations?: k8s.types.input.core.v1.Toleration[];
  resources?: k8s.types.input.core.v1.ResourceRequirements;
}

export interface HomeAssistantArgs {
  provider: k8s.Provider;
  namespace?: string;
  /** Image tag, e.g. 2026.12.3 */
  imageTag?: string;
  persistenceSize?: string;
  timezone?: string;
  ingress?: HomeAssistantIngressArgs;
  pod?: PodPlacementArgs;
}

const defaultConfigurationYaml = `
# Loads default set of integrations. Do not remove.
default_config:

frontend:
  themes: !include_dir_merge_named themes

automation: !include automations.yaml
script: !include scripts.yaml
scene: !include scenes.yaml
`.trimStart();

/** Seed reverse-proxy settings so Traefik X-Forwarded-* headers are accepted.
 * HA 2026.12 requires pending/yaml_migration_done and a full stable slot.
 */
const httpStorageJson = JSON.stringify(
  {
    version: 3,
    minor_version: 2,
    key: 'http',
    data: {
      stable: {
        server_port: 8123,
        ssl_peer_certificate_remote: false,
        cors_allowed_origins: ['https://cast.home-assistant.io'],
        use_x_forwarded_for: true,
        trusted_proxies: [
          '10.42.0.0/16',
          '10.43.0.0/16',
          '127.0.0.0/8',
          '192.168.8.0/24',
        ],
        login_attempts_threshold: -1,
        ip_ban_enabled: true,
        ssl_profile: 'intermediate_v6',
        use_x_frame_options: true,
        created_at: '2026-01-01T00:00:00+00:00',
        error: null,
        error_message: null,
      },
      pending: null,
      yaml_migration_done: true,
    },
  },
  null,
  2,
);

/**
 * Official Home Assistant Container behind Traefik.
 * @see https://www.home-assistant.io/installation/linux#docker-compose
 */
export class HomeAssistant extends pulumi.ComponentResource {
  readonly namespace: k8s.core.v1.Namespace;
  readonly pvc: k8s.core.v1.PersistentVolumeClaim;
  readonly deployment: k8s.apps.v1.Deployment;
  readonly service: k8s.core.v1.Service;
  readonly ingress?: k8s.networking.v1.Ingress;

  constructor(name: string, args: HomeAssistantArgs, opts?: pulumi.ComponentResourceOptions) {
    super('custom:infra:HomeAssistant', name, {}, opts);

    const nsName = args.namespace ?? name;
    const imageTag = args.imageTag ?? '2026.12.3';
    const timezone = args.timezone ?? 'Europe/London';

    this.namespace = new k8s.core.v1.Namespace(
      nsName,
      { metadata: { name: nsName } },
      { provider: args.provider, parent: this },
    );

    this.pvc = new k8s.core.v1.PersistentVolumeClaim(
      `${name}-config`,
      {
        metadata: {
          name: `${name}-config`,
          namespace: nsName,
        },
        spec: {
          accessModes: ['ReadWriteOnce'],
          resources: {
            requests: {
              storage: args.persistenceSize ?? '5Gi',
            },
          },
        },
      },
      { provider: args.provider, parent: this, dependsOn: this.namespace },
    );

    const initScript = `
set -eu
mkdir -p /config/.storage /config/themes
if [ ! -f /config/configuration.yaml ]; then
  cat > /config/configuration.yaml <<'YAML'
${defaultConfigurationYaml}YAML
fi
[ -f /config/automations.yaml ] || echo '[]' > /config/automations.yaml
[ -f /config/scripts.yaml ] || echo '{}' > /config/scripts.yaml
[ -f /config/scenes.yaml ] || echo '[]' > /config/scenes.yaml
# Rewrite incomplete seeds; HA 2026.12 crashes if "pending" is missing.
if [ ! -f /config/.storage/http ] || ! grep -q '"pending"' /config/.storage/http; then
  cat > /config/.storage/http <<'JSON'
${httpStorageJson}
JSON
fi
`.trim();

    const podConfig = (p?: PodPlacementArgs) =>
      p
        ? {
            nodeSelector: p.nodeSelector,
            tolerations: p.tolerations,
          }
        : {};

    this.deployment = new k8s.apps.v1.Deployment(
      name,
      {
        metadata: {
          namespace: nsName,
          labels: { app: name },
        },
        spec: {
          replicas: 1,
          strategy: { type: 'Recreate' },
          selector: {
            matchLabels: { app: name },
          },
          template: {
            metadata: {
              labels: { app: name },
            },
            spec: {
              initContainers: [
                {
                  name: 'seed-config',
                  image: 'busybox:1.37',
                  command: ['sh', '-c', initScript],
                  volumeMounts: [{ name: 'config', mountPath: '/config' }],
                },
              ],
              containers: [
                {
                  name: 'home-assistant',
                  image: `ghcr.io/home-assistant/home-assistant:${imageTag}`,
                  ports: [{ name: 'http', containerPort: 8123 }],
                  env: [{ name: 'TZ', value: timezone }],
                  volumeMounts: [{ name: 'config', mountPath: '/config' }],
                  readinessProbe: {
                    httpGet: { path: '/', port: 'http' },
                    initialDelaySeconds: 30,
                    periodSeconds: 10,
                    failureThreshold: 30,
                  },
                  livenessProbe: {
                    httpGet: { path: '/', port: 'http' },
                    initialDelaySeconds: 90,
                    periodSeconds: 20,
                    failureThreshold: 6,
                  },
                  resources: args.pod?.resources ?? {
                    requests: { cpu: '100m', memory: '512Mi' },
                    limits: { cpu: '1', memory: '1Gi' },
                  },
                },
              ],
              volumes: [
                {
                  name: 'config',
                  persistentVolumeClaim: { claimName: this.pvc.metadata.name },
                },
              ],
              ...podConfig(args.pod),
            },
          },
        },
      },
      { provider: args.provider, parent: this, dependsOn: [this.namespace, this.pvc] },
    );

    this.service = new k8s.core.v1.Service(
      name,
      {
        metadata: {
          namespace: nsName,
          labels: { app: name },
        },
        spec: {
          selector: { app: name },
          ports: [
            {
              name: 'http',
              port: 8123,
              targetPort: 'http',
            },
          ],
        },
      },
      { provider: args.provider, parent: this, dependsOn: this.deployment },
    );

    if (args.ingress?.enabled !== false && args.ingress?.host) {
      this.ingress = new k8s.networking.v1.Ingress(
        name,
        {
          metadata: {
            namespace: nsName,
            annotations: args.ingress.annotations,
          },
          spec: {
            ingressClassName: args.ingress.className ?? 'traefik',
            rules: [
              {
                host: args.ingress.host,
                http: {
                  paths: [
                    {
                      path: '/',
                      pathType: 'Prefix',
                      backend: {
                        service: {
                          name: this.service.metadata.name,
                          port: { number: 8123 },
                        },
                      },
                    },
                  ],
                },
              },
            ],
            tls: args.ingress.tlsSecretName
              ? [
                  {
                    secretName: args.ingress.tlsSecretName,
                    hosts: [args.ingress.host],
                  },
                ]
              : undefined,
          },
        },
        { provider: args.provider, parent: this, dependsOn: this.service },
      );
    }

    this.registerOutputs({
      namespace: this.namespace.metadata.name,
    });
  }
}
