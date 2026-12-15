import * as crypto from 'crypto';
import * as k8s from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';

export interface HomepageIngressArgs {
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

export interface HomepageArgs {
  provider: k8s.Provider;
  namespace?: string;
  /** Image tag, e.g. v2.10.0 */
  imageTag?: string;
  ingress?: HomepageIngressArgs;
  pod?: PodPlacementArgs;
}

const settingsYaml = `
title: Homelab
theme: dark
color: slate
headerStyle: clean
layout:
  Observability:
    style: row
    columns: 3
  Storage:
    style: row
    columns: 2
  Messaging:
    style: row
    columns: 2
  Tools:
    style: row
    columns: 2
`.trimStart();

const servicesYaml = `
- Observability:
    - Grafana:
        href: http://grafana.k3s.local
        description: Metrics, logs & traces UI
        icon: grafana.png
    - Loki:
        href: http://loki.k3s.local
        description: Log store API
        icon: loki.png
    - Tempo:
        href: http://tempo.k3s.local
        description: Trace store
        icon: tempo.png

- Storage:
    - MinIO:
        href: http://minio.k3s.local
        description: Object storage console
        icon: minio.png

- Messaging:
    - EMQX:
        href: http://emqx.k3s.local
        description: MQTT broker dashboard
        icon: emqx.png

- Tools:
    - Excalidraw:
        href: http://draw.k3s.local
        description: Collaborative whiteboard
        icon: mdi-draw
`.trimStart();

const widgetsYaml = `
- logo:
    icon: https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/homepage.png
- search:
    provider: duckduckgo
    target: _blank
- datetime:
    text_size: xl
    format:
      dateStyle: medium
      timeStyle: short
      hourCycle: h23
`.trimStart();

/**
 * getHomepage landing page — config via ConfigMap, Traefik ingress.
 * @see https://gethomepage.dev
 */
export class Homepage extends pulumi.ComponentResource {
  readonly namespace: k8s.core.v1.Namespace;
  readonly configMap: k8s.core.v1.ConfigMap;
  readonly deployment: k8s.apps.v1.Deployment;
  readonly service: k8s.core.v1.Service;
  readonly ingress?: k8s.networking.v1.Ingress;

  constructor(name: string, args: HomepageArgs, opts?: pulumi.ComponentResourceOptions) {
    super('custom:infra:Homepage', name, {}, opts);

    const nsName = args.namespace ?? name;
    const imageTag = args.imageTag ?? 'v2.10.0';
    const host = args.ingress?.host ?? 'home.k3s.local';

    this.namespace = new k8s.core.v1.Namespace(
      nsName,
      { metadata: { name: nsName } },
      { provider: args.provider, parent: this },
    );

    this.configMap = new k8s.core.v1.ConfigMap(
      `${name}-config`,
      {
        metadata: {
          namespace: nsName,
          labels: { app: name },
        },
        data: {
          'settings.yaml': settingsYaml,
          'services.yaml': servicesYaml,
          'widgets.yaml': widgetsYaml,
          'bookmarks.yaml': '[]\n',
          'docker.yaml': '',
          'kubernetes.yaml': '',
          // Required by Homepage even when unused; must exist under /app/config.
          'proxmox.yaml': '',
          'custom.css': '',
          'custom.js': '',
        },
      },
      { provider: args.provider, parent: this, dependsOn: this.namespace },
    );

    const configFiles = [
      'settings.yaml',
      'services.yaml',
      'widgets.yaml',
      'bookmarks.yaml',
      'docker.yaml',
      'kubernetes.yaml',
      'proxmox.yaml',
      'custom.css',
      'custom.js',
    ] as const;

    const configChecksum = crypto
      .createHash('sha256')
      .update(settingsYaml + servicesYaml + widgetsYaml)
      .digest('hex')
      .slice(0, 16);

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
          selector: {
            matchLabels: { app: name },
          },
          template: {
            metadata: {
              labels: { app: name },
              annotations: {
                'checksum/config': configChecksum,
              },
            },
            spec: {
              containers: [
                {
                  name: 'homepage',
                  image: `ghcr.io/gethomepage/homepage:${imageTag}`,
                  ports: [{ name: 'http', containerPort: 3000 }],
                  env: [
                    {
                      // Probes use pod IP as Host; ConfigMap+Traefik is LAN-only.
                      name: 'HOMEPAGE_ALLOWED_HOSTS',
                      value: '*',
                    },
                  ],
                  // Writable /app/config (Homepage copies skeleton files at boot).
                  // Our YAML is overlaid from the ConfigMap via subPath mounts.
                  volumeMounts: [
                    {
                      name: 'config',
                      mountPath: '/app/config',
                    },
                    ...configFiles.map((file) => ({
                      name: 'config-files',
                      mountPath: `/app/config/${file}`,
                      subPath: file,
                    })),
                  ],
                  readinessProbe: {
                    httpGet: {
                      path: '/',
                      port: 'http',
                      httpHeaders: [{ name: 'Host', value: host }],
                    },
                    initialDelaySeconds: 5,
                    periodSeconds: 10,
                  },
                  livenessProbe: {
                    httpGet: {
                      path: '/',
                      port: 'http',
                      httpHeaders: [{ name: 'Host', value: host }],
                    },
                    initialDelaySeconds: 15,
                    periodSeconds: 20,
                  },
                  resources: args.pod?.resources,
                },
              ],
              volumes: [
                {
                  name: 'config',
                  emptyDir: {},
                },
                {
                  name: 'config-files',
                  configMap: {
                    name: this.configMap.metadata.name,
                  },
                },
              ],
              ...podConfig(args.pod),
            },
          },
        },
      },
      { provider: args.provider, parent: this, dependsOn: [this.namespace, this.configMap] },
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
              port: 3000,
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
                          port: { number: 3000 },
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
