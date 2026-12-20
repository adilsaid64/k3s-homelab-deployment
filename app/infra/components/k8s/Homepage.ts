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

export interface HomepageProxmoxArgs {
  /** Proxmox UI / API base URL, e.g. https://192.168.8.231:8006 */
  url: string;
  /** Node name in proxmox.yaml / widget (usually `pve`). */
  nodeName?: string;
  /** Full token id: `user@pve!tokenname`. */
  tokenId: pulumi.Input<string>;
  tokenSecret: pulumi.Input<string>;
  /** Accept Proxmox self-signed TLS (default true). */
  insecure?: boolean;
}

export interface HomepageArgs {
  provider: k8s.Provider;
  namespace?: string;
  /** Image tag, e.g. v2.10.0 */
  imageTag?: string;
  ingress?: HomepageIngressArgs;
  pod?: PodPlacementArgs;
  /** Optional Proxmox API token for cluster + VM widgets. */
  proxmox?: HomepageProxmoxArgs;
}

const settingsYaml = `
title: Homelab
description: k3s · Proxmox · observability
theme: dark
color: zinc
headerStyle: underlined
statusStyle: dot
hideVersion: true
target: _blank
cardBlur: sm
background:
  image: https://images.unsplash.com/photo-1451187580459-43490279c0fa?auto=format&fit=crop&w=2560&q=80
  blur: sm
  saturate: 50
  brightness: 40
  opacity: 50
layout:
  Observability:
    style: row
    columns: 3
    icon: si-grafana-#f46800
  Storage:
    style: row
    columns: 2
    icon: si-minio-#c72e49
  Messaging:
    style: row
    columns: 2
    icon: mdi-broadcast-#00b578
  Tools:
    style: row
    columns: 3
    icon: mdi-tools-#60a5fa
  Infrastructure:
    style: row
    columns: 2
    icon: si-proxmox-#e57000
`.trimStart();

const servicesYaml = `
- Observability:
    - Grafana:
        href: http://grafana.k3s.local
        description: Metrics, logs & traces
        icon: si-grafana-#f46800
        siteMonitor: http://grafana.k3s.local
    - Loki:
        href: http://loki.k3s.local
        description: Log aggregation API
        icon: loki.png
        siteMonitor: http://loki.k3s.local/loki/api/v1/status/buildinfo
    - Tempo:
        href: http://tempo.k3s.local/ready
        description: Distributed traces
        icon: tempo.png
        siteMonitor: http://tempo.k3s.local/ready

- Storage:
    - MinIO:
        href: http://minio.k3s.local
        description: S3 object storage
        icon: si-minio-#c72e49
        siteMonitor: http://minio.k3s.local

- Messaging:
    - EMQX:
        href: http://emqx.k3s.local
        description: MQTT broker dashboard
        icon: emqx.png
        siteMonitor: http://emqx.k3s.local
    - MQTT Broker:
        href: mqtt://192.168.8.187:1883
        description: tcp://192.168.8.187:1883 (anonymous)
        icon: mdi-broadcast-#00b578

- Tools:
    - Excalidraw:
        href: http://draw.k3s.local
        description: Collaborative whiteboard
        icon: mdi-draw-pen-#a78bfa
        siteMonitor: http://draw.k3s.local
    - Homepage:
        href: http://home.k3s.local
        description: This dashboard
        icon: homepage.png
        siteMonitor: http://home.k3s.local
    - Home Assistant:
        href: http://ha.k3s.local
        description: Home automation hub
        icon: si-homeassistant-#18bcf2
        siteMonitor: http://ha.k3s.local

- Infrastructure:
    - Proxmox:
        href: "{{HOMEPAGE_VAR_PROXMOX_URL}}"
        description: Hypervisor · VMs & LXCs
        icon: si-proxmox-#e57000
        siteMonitor: "{{HOMEPAGE_VAR_PROXMOX_URL}}"
        widget:
          type: proxmox
          url: "{{HOMEPAGE_VAR_PROXMOX_URL}}"
          username: "{{HOMEPAGE_VAR_PROXMOX_TOKEN}}"
          password: "{{HOMEPAGE_VAR_PROXMOX_SECRET}}"
          node: "{{HOMEPAGE_VAR_PROXMOX_NODE}}"
          insecure: true
    - Ubuntu Desktop:
        href: http://home.k3s.local
        description: RDP → 192.168.8.158 (ubuntu / password)
        icon: si-ubuntu-#e95420
    - k3s API:
        href: https://192.168.8.187:6443
        description: Kubernetes control plane
        icon: si-kubernetes-#326ce5
        siteMonitor: http://192.168.8.187
`.trimStart();

const widgetsYaml = `
- logo:
    icon: https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/kubernetes.png
- greeting:
    text_size: xl
- search:
    provider: duckduckgo
    target: _blank
    showSearchSuggestions: true
- datetime:
    text_size: xl
    locale: en-GB
    format:
      dateStyle: medium
      timeStyle: short
      hourCycle: h23
`.trimStart();

const bookmarksYaml = `
- Quick links:
    - Grafana Explore:
        - abbr: GX
          href: http://grafana.k3s.local/explore
          icon: si-grafana-#f46800
    - MinIO Console:
        - abbr: S3
          href: http://minio.k3s.local
          icon: si-minio-#c72e49
    - EMQX:
        - abbr: MQ
          href: http://emqx.k3s.local
          icon: emqx.png
- Docs:
    - Homepage:
        - abbr: HP
          href: https://gethomepage.dev
          icon: homepage.png
    - k3s:
        - abbr: K3
          href: https://docs.k3s.io
          icon: si-kubernetes-#326ce5
`.trimStart();

/**
 * getHomepage landing page — config via ConfigMap, Traefik ingress.
 * @see https://gethomepage.dev
 */
export class Homepage extends pulumi.ComponentResource {
  readonly namespace: k8s.core.v1.Namespace;
  readonly configMap: k8s.core.v1.ConfigMap;
  readonly secrets?: k8s.core.v1.Secret;
  readonly deployment: k8s.apps.v1.Deployment;
  readonly service: k8s.core.v1.Service;
  readonly ingress?: k8s.networking.v1.Ingress;

  constructor(name: string, args: HomepageArgs, opts?: pulumi.ComponentResourceOptions) {
    super('custom:infra:Homepage', name, {}, opts);

    const nsName = args.namespace ?? name;
    const imageTag = args.imageTag ?? 'v2.10.0';
    const host = args.ingress?.host ?? 'home.k3s.local';
    const proxmoxNode = args.proxmox?.nodeName ?? 'pve';
    const proxmoxUrl = (args.proxmox?.url ?? '').replace(/\/$/, '');
    const proxmoxInsecure = args.proxmox?.insecure ?? true;

    const proxmoxYaml = args.proxmox
      ? `
${proxmoxNode}:
  url: {{HOMEPAGE_VAR_PROXMOX_URL}}
  token: "{{HOMEPAGE_VAR_PROXMOX_TOKEN}}"
  secret: "{{HOMEPAGE_VAR_PROXMOX_SECRET}}"
  insecure: ${proxmoxInsecure}
`.trimStart()
      : '';

    this.namespace = new k8s.core.v1.Namespace(
      nsName,
      { metadata: { name: nsName } },
      { provider: args.provider, parent: this },
    );

    if (args.proxmox) {
      this.secrets = new k8s.core.v1.Secret(
        `${name}-proxmox`,
        {
          metadata: {
            namespace: nsName,
            labels: { app: name },
          },
          stringData: {
            HOMEPAGE_VAR_PROXMOX_URL: proxmoxUrl,
            HOMEPAGE_VAR_PROXMOX_NODE: proxmoxNode,
            HOMEPAGE_VAR_PROXMOX_TOKEN: args.proxmox.tokenId,
            HOMEPAGE_VAR_PROXMOX_SECRET: args.proxmox.tokenSecret,
          },
        },
        { provider: args.provider, parent: this, dependsOn: this.namespace },
      );
    }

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
          'bookmarks.yaml': bookmarksYaml,
          'docker.yaml': '',
          'kubernetes.yaml': '',
          'proxmox.yaml': proxmoxYaml,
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
      .update(settingsYaml + servicesYaml + widgetsYaml + bookmarksYaml)
      .digest('hex')
      .slice(0, 16);

    // siteMonitor runs in-cluster; map *.k3s.local → Traefik node IP.
    const ingressHostnames = [
      'home.k3s.local',
      'grafana.k3s.local',
      'loki.k3s.local',
      'tempo.k3s.local',
      'minio.k3s.local',
      'emqx.k3s.local',
      'draw.k3s.local',
      'ha.k3s.local',
    ];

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
              hostAliases: [
                {
                  ip: '192.168.8.187',
                  hostnames: ingressHostnames,
                },
              ],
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
                  envFrom: this.secrets
                    ? [{ secretRef: { name: this.secrets.metadata.name } }]
                    : undefined,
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
