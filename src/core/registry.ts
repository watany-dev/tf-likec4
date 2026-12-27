import type { EdgeKind } from "./ir.js";

export type ElementKind =
  | "function"
  | "database"
  | "bucket"
  | "queue"
  | "topic"
  | "api"
  | "service"
  | "workflow"
  | "rule"
  | "loadbalancer"
  | "cdn"
  | "ecs"
  | "registry"
  | "key"
  | "alarm"
  | "network"
  | "security"
  | "management"
  | "filesystem"
  | "analytics"
  | "ai"
  | "instance"
  | "devtools"
  | "resource";

/** An icon bundled with LikeC4 (`@likec4/icons/aws` or `@likec4/icons/bootstrap`). */
export type Icon = `aws:${string}` | `bootstrap:${string}`;

/** A Terraform type without `aws_`, with `*` for any end. */
export type Pattern = string;

export function matches(pattern: Pattern, type: string): boolean {
  const name = type.replace(/^aws_/, "");
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

export const matchesAny = (patterns: readonly Pattern[], type: string) =>
  patterns.some((pattern) => matches(pattern, type));

/** Kind and icon of a type: the first row that matches. */
export const KIND_RULES: readonly (readonly [Pattern, ElementKind, Icon?])[] = [
  ["lambda_*", "function", "aws:lambda"],
  ["dynamodb_*", "database", "aws:dynamo-db"],
  ["dax_*", "database", "aws:dynamo-db"],
  ["db_event_subscription", "rule", "aws:rds"],
  ["db_*", "database", "aws:rds"],
  ["rds_*", "database", "aws:rds"],
  ["docdb*", "database", "aws:document-db"],
  ["neptune*", "database", "aws:neptune"],
  ["elasticache_*", "database", "aws:elasti-cache"],
  ["memorydb_*", "database", "aws:memory-db-for-redis"],
  ["keyspaces_*", "database", "aws:keyspaces"],
  ["dsql_*", "database", "aws:aurora"],
  ["redshift*", "database", "aws:redshift"],
  ["timestream*", "database", "aws:timestream"],
  ["dms_*", "database", "aws:database-migration-service"],
  ["s3_*", "bucket", "aws:simple-storage-service"],
  ["s3control_*", "bucket", "aws:simple-storage-service"],
  ["s3tables_*", "bucket", "aws:simple-storage-service"],
  ["s3vectors_*", "bucket", "aws:simple-storage-service"],
  ["sqs_*", "queue", "aws:simple-queue-service"],
  ["mq_*", "queue", "aws:mq"],
  ["sns_*", "topic", "aws:simple-notification-service"],
  ["cloudwatch_event_bus", "topic", "aws:event-bridge"],
  ["cloudwatch_event_*", "rule", "aws:event-bridge"],
  ["scheduler_*", "rule", "aws:event-bridge"],
  ["pipes_*", "rule", "aws:event-bridge"],
  ["schemas_*", "rule", "aws:event-bridge"],
  ["kms_*", "key", "aws:key-management-service"],
  ["ecs_service", "service", "aws:elastic-container-service"],
  ["ecs_*", "ecs", "aws:elastic-container-service"],
  ["apprunner_*", "service", "aws:app-runner"],
  ["ecr*", "registry", "aws:elastic-container-registry"],
  ["cloudwatch_metric_alarm", "alarm", "aws:cloud-watch"],
  ["cloudwatch_composite_alarm", "alarm", "aws:cloud-watch"],
  ["cloudwatch_dashboard", "alarm", "aws:cloud-watch"],
  ["cloudwatch_*", "management", "aws:cloud-watch"],
  ["synthetics_*", "management", "aws:cloud-watch"],
  ["vpc_endpoint", "network", "aws:private-link"],
  ["vpc", "network", "aws:virtual-private-cloud"],
  ["default_vpc", "network", "aws:virtual-private-cloud"],
  ["vpc_*", "network", "aws:virtual-private-cloud"],
  ["vpclattice_*", "network", "aws:vpc-lattice"],
  ["ec2_transit_gateway*", "network", "aws:transit-gateway"],
  ["networkfirewall_*", "security", "aws:network-firewall"],
  ["vpn_*", "network", "aws:site-to-site-vpn"],
  ["customer_gateway", "network", "aws:site-to-site-vpn"],
  ["dx_*", "network", "aws:direct-connect"],
  ["route53*", "network", "aws:route-53"],
  ["service_discovery_*", "network", "aws:cloud-map"],
  ["globalaccelerator_*", "cdn", "aws:global-accelerator"],
  ["security_group", "security", "bootstrap:shield-lock"],
  ["instance", "instance", "aws:ec2"],
  ["spot_*", "instance", "aws:ec2"],
  ["ec2_*", "instance", "aws:ec2"],
  ["launch_*", "instance", "aws:ec2"],
  ["key_pair", "instance", "aws:ec2"],
  ["autoscaling_*", "instance", "aws:ec2-auto-scaling"],
  ["ebs_*", "filesystem", "aws:elastic-block-store"],
  ["eks_*", "instance", "aws:elastic-kubernetes-service"],
  ["batch_*", "instance", "aws:batch"],
  ["elastic_beanstalk_*", "instance", "aws:elastic-beanstalk"],
  ["lightsail_*", "instance", "aws:lightsail"],
  ["api_gateway_*", "api", "aws:api-gateway"],
  ["apigatewayv2_*", "api", "aws:api-gateway"],
  ["appsync_*", "api", "aws:app-sync"],
  ["sfn_*", "workflow", "aws:step-functions"],
  ["mwaa_*", "workflow", "aws:managed-workflows-for-apache-airflow"],
  ["lb*", "loadbalancer", "aws:elastic-load-balancing"],
  ["alb*", "loadbalancer", "aws:elastic-load-balancing"],
  ["elb*", "loadbalancer", "aws:elastic-load-balancing"],
  ["cloudfront_*", "cdn", "aws:cloud-front"],
  ["amplify_*", "cdn", "aws:amplify"],
  ["waf*", "security", "aws:waf"],
  ["shield_*", "security", "aws:shield"],
  ["guardduty_*", "security", "aws:guard-duty"],
  ["securityhub_*", "security", "aws:security-hub"],
  ["inspector*", "security", "aws:inspector"],
  ["macie2_*", "security", "aws:macie"],
  ["detective_*", "security", "aws:detective"],
  ["lakeformation_*", "security", "aws:lake-formation"],
  ["cognito_*", "security", "aws:cognito"],
  ["secretsmanager_*", "security", "aws:secrets-manager"],
  ["acm_*", "security", "aws:certificate-manager"],
  ["acmpca_*", "security", "aws:private-certificate-authority"],
  ["cloudtrail*", "management", "aws:cloud-trail"],
  ["config_*", "management", "aws:config"],
  ["chatbot_*", "management", "aws:chatbot"],
  ["ssm_*", "management", "aws:systems-manager"],
  ["servicecatalog*", "management", "aws:service-catalog"],
  ["backup_*", "management", "aws:backup"],
  ["cloudformation_*", "management", "aws:cloud-formation"],
  ["appconfig_*", "management", "aws:app-config"],
  ["grafana_*", "management", "aws:managed-grafana"],
  ["prometheus_*", "management", "aws:managed-service-for-prometheus"],
  ["efs_*", "filesystem", "aws:efs"],
  ["fsx_*", "filesystem", "aws:fsx"],
  ["transfer_*", "filesystem", "aws:transfer-family"],
  ["datasync_*", "filesystem", "aws:data-sync"],
  ["glue_*", "analytics", "aws:glue"],
  ["athena_*", "analytics", "aws:athena"],
  ["opensearch*", "analytics", "aws:open-search-service"],
  ["elasticsearch_*", "analytics", "aws:open-search-service"],
  ["kinesis_firehose_*", "analytics", "aws:kinesis-firehose"],
  ["kinesis*", "analytics", "aws:kinesis-data-streams"],
  ["msk*", "analytics", "aws:managed-streaming-for-apache-kafka"],
  ["emr*", "analytics", "aws:emr"],
  ["quicksight_*", "analytics", "aws:quick-sight"],
  ["bedrock*", "ai"],
  ["kendra_*", "ai", "aws:kendra"],
  ["sagemaker_*", "ai", "aws:sage-maker"],
  ["codepipeline*", "devtools", "aws:code-pipeline"],
  ["codebuild_*", "devtools", "aws:code-build"],
  ["codecommit_*", "devtools", "aws:code-commit"],
  ["codedeploy_*", "devtools", "aws:code-deploy"],
  ["codeartifact_*", "devtools", "aws:code-artifact"],
  ["codestar*", "devtools"],
  ["codeconnections_*", "devtools"],
  ["ses*", "resource", "aws:simple-email-service"],
  ["iot_*", "resource", "aws:io-t-core"],
];

type LikeC4Color =
  | "amber"
  | "blue"
  | "green"
  | "secondary"
  | "indigo"
  | "slate"
  | "red"
  | "gray"
  | "sky"
  | "muted";

type LikeC4Shape = "rectangle" | "storage" | "bucket" | "queue";

export const KIND_STYLES: {
  readonly [kind in ElementKind]: { color: LikeC4Color; shape: LikeC4Shape };
} = {
  function: { color: "amber", shape: "rectangle" },
  service: { color: "amber", shape: "rectangle" },
  ecs: { color: "amber", shape: "rectangle" },
  registry: { color: "green", shape: "rectangle" },
  database: { color: "blue", shape: "storage" },
  bucket: { color: "green", shape: "bucket" },
  queue: { color: "secondary", shape: "queue" },
  topic: { color: "secondary", shape: "rectangle" },
  rule: { color: "secondary", shape: "rectangle" },
  workflow: { color: "secondary", shape: "rectangle" },
  api: { color: "indigo", shape: "rectangle" },
  loadbalancer: { color: "indigo", shape: "rectangle" },
  cdn: { color: "indigo", shape: "rectangle" },
  key: { color: "slate", shape: "rectangle" },
  alarm: { color: "red", shape: "rectangle" },
  instance: { color: "amber", shape: "rectangle" },
  filesystem: { color: "green", shape: "storage" },
  network: { color: "indigo", shape: "rectangle" },
  analytics: { color: "indigo", shape: "rectangle" },
  ai: { color: "blue", shape: "rectangle" },
  security: { color: "red", shape: "rectangle" },
  management: { color: "slate", shape: "rectangle" },
  devtools: { color: "secondary", shape: "rectangle" },
  resource: { color: "gray", shape: "rectangle" },
};

export const RELATION_STYLES: {
  readonly [kind in EdgeKind]: {
    title: string;
    color: LikeC4Color;
    line: "solid" | "dashed" | "dotted";
  };
} = {
  read: { title: "reads", color: "green", line: "solid" },
  write: { title: "writes", color: "amber", line: "solid" },
  readwrite: { title: "reads/writes", color: "blue", line: "solid" },
  invoke: { title: "invokes", color: "sky", line: "solid" },
  route: { title: "routes", color: "indigo", line: "solid" },
  connect: { title: "connects", color: "slate", line: "dashed" },
  trigger: { title: "triggers", color: "secondary", line: "dashed" },
  publish: { title: "publishes", color: "secondary", line: "dashed" },
  uses: { title: "uses", color: "gray", line: "dotted" },
  monitor: { title: "monitors", color: "red", line: "dashed" },
  deploy: { title: "deploys", color: "indigo", line: "dashed" },
  hosts: { title: "hosts", color: "gray", line: "dotted" },
};

/** Never drawn: IAM becomes relations, and the rest names nothing that a reader looks for. */
export const HIDDEN: readonly Pattern[] = [
  "account_*",
  "ami*",
  "api_gateway_account",
  "api_gateway_api_key",
  "athena_capacity_reservation",
  "backup_global_settings",
  "backup_region_settings",
  "cloudformation_type",
  "cloudtrail_organization_delegated_admin_account",
  "cloudwatch_alarm_mute_rule",
  "cloudwatch_log_account_policy",
  "cloudwatch_log_anomaly_detector",
  "cloudwatch_log_data_protection_policy",
  "cloudwatch_log_delivery_destination_policy",
  "cloudwatch_log_destination_policy",
  "cloudwatch_log_group",
  "cloudwatch_log_index_policy",
  "cloudwatch_log_resource_policy",
  "cloudwatch_log_storage_tier_policy",
  "cloudwatch_log_stream",
  "cloudwatch_log_transformer",
  "cloudwatch_query_definition",
  "codebuild_source_credential",
  "codedeploy_deployment_config",
  "config_aggregate_authorization",
  "config_retention_configuration",
  "default_network_acl",
  "default_route_table",
  "default_security_group",
  "default_vpc_dhcp_options",
  "detective_organization_*",
  "ebs_default_kms_key",
  "ebs_encryption_by_default",
  "ebs_snapshot_block_public_access",
  "ec2_allowed_images_settings",
  "ec2_availability_zone_group",
  "ec2_default_credit_specification",
  "ec2_image_block_public_access",
  "ec2_instance_metadata_defaults",
  "ec2_serial_console_access",
  "ec2_tag",
  "ecr_account_setting",
  "ecr_pull_time_update_exclusion",
  "ecr_registry_*",
  "ecs_account_setting_default",
  "ecs_tag",
  "eip*",
  "emr_block_public_access_configuration",
  "glue_data_catalog_encryption_settings",
  "glue_resource_policy",
  "guardduty_organization_admin_account",
  "iam_*",
  "inspector2_delegated_admin_account",
  "kinesis_account_settings",
  "lambda_invocation",
  "macie2_organization_admin_account",
  "opensearchserverless_access_policy",
  "opensearchserverless_lifecycle_policy",
  "opensearchserverless_security_*",
  "placement_group",
  "ram_*",
  "rds_certificate",
  "resourcegroups_*",
  "s3_account_public_access_block",
  "secretsmanager_tag",
  "securityhub_organization_admin_account",
  "servicequotas_*",
  "sns_sms_preferences",
  "spot_datafeed_subscription",
  "ssm_default_patch_baseline",
  "ssm_service_setting",
  "transfer_tag",
  "vpc_block_public_access_options",
  "vpc_dhcp_options*",
  "vpc_ipam_organization_admin_account",
  "xray_encryption_config",
  "xray_resource_policy",
];

export interface AttachRule {
  readonly type: Pattern;
  /** Attributes of the setting that name what it belongs to. */
  readonly to: readonly string[];
  /** What it can belong to, where the attributes name other things too. */
  readonly owners?: readonly Pattern[];
  /** Whether an instance that belongs to none, or to one of several, is a box of its own. */
  readonly standsAlone?: true;
}

const attach = (type: Pattern, ...to: readonly string[]): AttachRule => ({ type, to });

/** A part of an FSx file system. `REFS` has a row for each, to what it may belong to when it stands alone. */
const fsxPart = (type: Pattern, ...to: readonly string[]): AttachRule => ({
  ...attach(type, ...to),
  owners: ["fsx_*"],
  standsAlone: true,
});

/**
 * Settings of another resource, which are in its box and, unless they stand alone, in none without it.
 * The first match wins.
 */
export const ATTACH_RULES: readonly AttachRule[] = [
  attach("acm_certificate_validation", "certificate_arn"),
  ...["lb", "alb"].flatMap((lb) => [
    attach(`${lb}_listener`, "load_balancer_arn"),
    attach(`${lb}_listener_*`, "listener_arn"),
    attach(`${lb}_target_group_attachment`, "target_group_arn"),
  ]),
  attach("api_gateway_base_path_mapping", "api_id"),
  attach("api_gateway_domain_name", "certificate_arn", "regional_certificate_arn"),
  attach("api_gateway_domain_name_access_association", "domain_name_arn"),
  attach("api_gateway_usage_plan", "api_stages.api_id"),
  attach("api_gateway_usage_plan_key", "usage_plan_id"),
  attach("api_gateway_*", "rest_api_id"),
  attach("apigatewayv2_domain_name", "domain_name_configuration.certificate_arn"),
  attach("apigatewayv2_routing_rule", "action.invoke_api.api_id"),
  attach("apigatewayv2_*", "api_id"),
  {
    ...attach("appautoscaling_*", "resource_id"),
    owners: ["ecs_service", "dynamodb_table", "lambda_*", "rds_cluster", "sagemaker_*", "msk_*"],
  },
  attach("appsync_domain_name", "certificate_arn"),
  attach("appsync_source_api_association", "merged_api_id", "merged_api_arn"),
  attach("appsync_*", "api_id"),
  attach("athena_named_query", "workgroup", "database"),
  attach("athena_prepared_statement", "workgroup"),
  attach("autoscaling_*", "autoscaling_group_name", "group_names"),
  attach("backup_selection", "plan_id"),
  attach("backup_vault_*", "backup_vault_name"),
  attach("bedrock_guardrail_version", "guardrail_arn"),
  attach("bedrockagent_agent_*", "agent_id"),
  attach("bedrockagent_data_source", "knowledge_base_id"),
  attach("cloudfront_distribution_tenant", "distribution_id"),
  attach("cloudfront_monitoring_subscription", "distribution_id"),
  attach("cloudfrontkeyvaluestore_*", "key_value_store_arn"),
  attach("cloudwatch_event_archive", "event_source_arn"),
  attach("cloudwatch_event_bus_policy", "event_bus_name"),
  attach("cloudwatch_event_permission", "event_bus_name"),
  attach("cloudwatch_event_target", "rule"),
  attach("cloudwatch_log_subscription_filter", "destination_arn"),
  attach("codebuild_webhook", "project_name"),
  attach("codecommit_trigger", "repository_name"),
  attach("codedeploy_deployment_group", "app_name"),
  attach("codepipeline_webhook", "target_pipeline"),
  attach("cognito_identity_pool_*", "identity_pool_id"),
  attach("cognito_identity_provider", "user_pool_id"),
  attach("cognito_managed_*", "user_pool_id"),
  attach("cognito_resource_server", "user_pool_id"),
  attach("cognito_risk_configuration", "user_pool_id"),
  attach("cognito_user", "user_pool_id"),
  attach("cognito_user_group", "user_pool_id"),
  attach("cognito_user_in_group", "user_pool_id"),
  attach("cognito_user_pool_*", "user_pool_id"),
  attach("config_configuration_recorder_status", "name"),
  attach("config_remediation_configuration", "config_rule_name"),
  attach("db_instance_*", "db_instance_identifier", "source_db_instance_arn"),
  attach("db_proxy_*", "db_proxy_name"),
  attach("db_subnet_group", "subnet_ids"),
  attach("docdb_cluster_instance", "cluster_identifier"),
  attach("docdb_subnet_group", "subnet_ids"),
  attach("dynamodb_*", "table_name", "global_table_arn", "table_arn", "resource_arn"),
  attach(
    "ec2_transit_gateway_*",
    "transit_gateway_id",
    "transit_gateway_attachment_id",
    "transit_gateway_metering_policy_id",
    "transit_gateway_multicast_domain_id",
    "transit_gateway_policy_table_id",
  ),
  attach("ecr_lifecycle_policy", "repository"),
  attach("ecr_repository_policy", "repository"),
  attach("ecrpublic_repository_policy", "repository_name"),
  attach("ecs_cluster_capacity_providers", "cluster_name"),
  attach("efs_*", "file_system_id", "source_file_system_id"),
  attach("eks_*", "cluster_name"),
  attach("elasticache_subnet_group", "subnet_ids"),
  attach("elb_attachment", "elb"),
  attach("flow_log", "vpc_id", "subnet_id", "transit_gateway_id"),
  fsxPart("fsx_data_repository_association", "file_system_id"),
  fsxPart("fsx_ontap_storage_virtual_machine", "file_system_id"),
  fsxPart("fsx_ontap_volume", "storage_virtual_machine_id"),
  fsxPart("fsx_openzfs_snapshot", "volume_id"),
  fsxPart("fsx_openzfs_volume", "parent_volume_id"),
  fsxPart(
    "fsx_s3_access_point_attachment",
    "ontap_configuration.volume_id",
    "openzfs_configuration.volume_id",
  ),
  attach("globalaccelerator_endpoint_group", "listener_arn"),
  attach("globalaccelerator_listener", "accelerator_arn"),
  attach("glue_catalog_table", "database_name"),
  attach("glue_partition*", "database_name"),
  attach("grafana_*", "workspace_id"),
  attach("guardduty_malware_protection_plan", "protected_resource.s3_bucket.bucket_name"),
  attach("guardduty_*", "detector_id"),
  attach("internet_gateway*", "vpc_id"),
  attach("egress_only_internet_gateway", "vpc_id"),
  attach("kinesis_resource_policy", "resource_arn"),
  attach("kinesis_stream_consumer", "stream_arn"),
  attach("kms_alias", "target_key_id"),
  attach("kms_grant", "key_id"),
  attach("kms_key_policy", "key_id"),
  attach("lambda_layer_version_permission", "layer_name"),
  attach("lambda_*", "function_name", "resource_arn"),
  attach("lb_trust_store_revocation", "trust_store_arn"),
  attach("main_route_table_association", "vpc_id"),
  attach("memorydb_subnet_group", "subnet_ids"),
  attach("msk_cluster_policy", "cluster_arn"),
  attach("msk_scram_secret_association", "cluster_arn"),
  attach("msk_single_scram_secret_association", "cluster_arn"),
  attach("msk_topic", "cluster_arn"),
  attach("nat_gateway*", "subnet_id", "nat_gateway_id"),
  attach("neptune_cluster_*", "cluster_identifier", "db_cluster_identifier"),
  attach("neptune_subnet_group", "subnet_ids"),
  attach("network_acl", "vpc_id"),
  attach("network_acl_*", "network_acl_id"),
  attach("network_interface", "attachment.instance", "subnet_id"),
  attach("network_interface_*", "instance_id", "network_interface_id"),
  attach("networkfirewall_logging_configuration", "firewall_arn"),
  attach("opensearch_domain_*", "domain_name"),
  attach("rds_cluster_snapshot_copy", "source_db_cluster_snapshot_identifier"),
  attach("rds_cluster_*", "cluster_identifier", "db_cluster_identifier", "resource_arn"),
  attach("redshift_cluster_iam_roles", "cluster_identifier"),
  attach("redshift_subnet_group", "subnet_ids"),
  attach("route", "route_table_id"),
  attach("route53_hosted_zone_dnssec", "hosted_zone_id"),
  attach("route53_key_signing_key", "hosted_zone_id"),
  attach("route53_query_log", "zone_id"),
  attach("route53_record", "zone_id"),
  attach("route53_records_exclusive", "zone_id"),
  attach("route53_zone_association", "zone_id"),
  attach("route_table", "vpc_id"),
  attach("route_table_association", "route_table_id"),
  attach("s3_access_point", "bucket"),
  attach("s3_bucket_*", "bucket"),
  attach("s3_object", "bucket"),
  attach("s3_object_copy", "bucket"),
  attach("schemas_registry_policy", "registry_name"),
  attach("secretsmanager_secret_*", "secret_id", "secret_arn"),
  attach("security_group_rule", "security_group_id"),
  attach("service_discovery_instance", "service_id"),
  attach("sesv2_configuration_set_event_destination", "configuration_set_name"),
  attach("ses_event_destination", "configuration_set_name"),
  attach("ses_domain_*", "domain"),
  attach("ses_identity_*", "identity"),
  attach("sesv2_email_identity_*", "email_identity"),
  attach("sfn_alias", "routing_configuration.state_machine_version_arn"),
  attach("sns_topic_subscription", "topic_arn"),
  attach("sns_topic_*", "arn"),
  attach("sqs_queue_*", "queue_url"),
  attach("subnet", "vpc_id"),
  attach("synthetics_group_association", "group_name"),
  attach("transfer_ssh_key", "server_id"),
  attach("transfer_user", "server_id"),
  attach("volume_attachment", "instance_id"),
  attach("vpc_endpoint_service_*", "vpc_endpoint_service_id", "service_id"),
  attach("vpc_endpoint_*", "vpc_endpoint_id"),
  attach("vpc_ipv4_cidr_block_association", "vpc_id"),
  attach("vpc_ipv6_cidr_block_association", "vpc_id"),
  attach("vpc_peering_connection_*", "vpc_peering_connection_id"),
  attach("vpc_security_group_*", "security_group_id"),
  attach("vpn_connection_route", "vpn_connection_id"),
  attach("vpn_gateway", "vpc_id"),
  attach("vpn_gateway_*", "vpn_gateway_id"),
  attach("wafv2_web_acl_association", "web_acl_arn"),
  attach("wafv2_web_acl_logging_configuration", "resource_arn"),
  attach("wafv2_web_acl_rule*", "web_acl_arn"),
  attach("app_cookie_stickiness_policy", "load_balancer"),
  attach("codeartifact_domain_permissions_policy", "domain"),
  attach("codeartifact_repository_permissions_policy", "repository"),
  attach("codebuild_resource_policy", "resource_arn"),
  attach("codecommit_approval_rule_template_association", "repository_name"),
  attach("cognito_log_delivery_configuration", "user_pool_id"),
  attach("db_cluster_snapshot", "db_cluster_identifier"),
  attach("db_snapshot", "db_instance_identifier"),
  attach("db_snapshot_copy", "source_db_snapshot_identifier"),
  attach("dms_replication_subnet_group", "subnet_ids"),
  attach("docdb_cluster_snapshot", "db_cluster_identifier"),
  attach("ebs_fast_snapshot_restore", "snapshot_id"),
  attach("ec2_client_vpn_authorization_rule", "client_vpn_endpoint_id"),
  attach("ec2_client_vpn_network_association", "client_vpn_endpoint_id"),
  attach("ec2_client_vpn_route", "client_vpn_endpoint_id"),
  attach("ec2_instance_state", "instance_id"),
  attach("ec2_managed_prefix_list_entry", "prefix_list_id"),
  attach("ec2_subnet_cidr_reservation", "subnet_id"),
  attach("ec2_traffic_mirror_filter_rule", "traffic_mirror_filter_id"),
  attach("elasticache_user_group_association", "user_group_id"),
  attach("elasticsearch_domain_*", "domain_name"),
  attach("emr_instance_*", "cluster_id"),
  attach("emr_managed_scaling_policy", "cluster_id"),
  attach("emr_studio_session_mapping", "studio_id"),
  attach("kinesisanalyticsv2_application_snapshot", "application_name"),
  attach("lb_cookie_stickiness_policy", "load_balancer"),
  attach("lb_ssl_negotiation_policy", "load_balancer"),
  attach("load_balancer_*", "load_balancer_name"),
  attach("memorydb_snapshot", "cluster_name"),
  attach("opensearch_authorize_vpc_endpoint_access", "domain_name"),
  attach("opensearch_package_association", "domain_name"),
  attach("prometheus_alert_manager_definition", "workspace_id"),
  attach("prometheus_query_logging_configuration", "workspace_id"),
  attach("prometheus_resource_policy", "workspace_id"),
  attach("prometheus_rule_group_namespace", "workspace_id"),
  attach("prometheus_scraper_logging_configuration", "scraper_id"),
  attach("prometheus_workspace_configuration", "workspace_id"),
  attach("redshift_cluster_snapshot", "cluster_identifier"),
  attach("redshift_logging", "cluster_identifier"),
  attach("redshift_partner", "cluster_identifier"),
  attach("redshift_resource_policy", "resource_arn"),
  attach("redshift_snapshot_copy", "cluster_identifier"),
  attach("redshift_snapshot_schedule_association", "cluster_identifier"),
  attach("redshift_usage_limit", "cluster_identifier"),
  attach("redshiftserverless_custom_domain_association", "workgroup_name"),
  attach("redshiftserverless_resource_policy", "resource_arn"),
  attach("redshiftserverless_usage_limit", "resource_arn"),
  attach("route53_resolver_firewall_rule", "firewall_rule_group_id"),
  attach("route53_resolver_firewall_rule_group_association", "firewall_rule_group_id"),
  attach("route53_resolver_query_log_config_association", "resolver_query_log_config_id"),
  attach("route53_resolver_rule_association", "resolver_rule_id"),
  attach("route53_vpc_association_authorization", "zone_id"),
  attach("s3control_access_point_policy", "access_point_arn"),
  attach("s3control_bucket_*", "bucket"),
  attach("s3tables_namespace", "table_bucket_arn"),
  attach("s3tables_table_bucket_*", "table_bucket_arn"),
  attach("s3tables_table_policy", "table_bucket_arn"),
  attach("s3tables_table_replication", "table_arn"),
  attach("s3vectors_index", "vector_bucket_name"),
  attach("s3vectors_vector_bucket_policy", "vector_bucket_arn"),
  attach("sagemaker_model_package_group_policy", "model_package_group_name"),
  attach("servicecatalog_principal_portfolio_association", "portfolio_id"),
  attach("servicecatalog_portfolio_share", "portfolio_id"),
  attach("servicecatalog_product_portfolio_association", "product_id", "portfolio_id"),
  attach("ssm_maintenance_window_*", "window_id"),
  attach("ssm_patch_group", "baseline_id"),
  attach("transfer_access", "server_id"),
  attach("transfer_agreement", "server_id"),
  attach("transfer_host_key", "server_id"),
  attach("transfer_web_app_customization", "web_app_id"),
  attach("vpc_block_public_access_exclusion", "vpc_id", "subnet_id"),
  attach("vpc_ipam_pool_cidr*", "ipam_pool_id"),
  attach("vpc_route_server_propagation", "route_server_id"),
  attach("vpc_route_server_vpc_association", "vpc_id"),
  attach("vpclattice_auth_policy", "resource_identifier"),
  attach("vpclattice_listener", "service_identifier"),
  attach("vpclattice_listener_rule", "service_identifier"),
  attach("vpclattice_resource_policy", "resource_arn"),
  attach("vpclattice_target_group_attachment", "target_group_identifier"),
  attach("wafregional_web_acl_association", "web_acl_id"),
];

/** Types that a pattern of `ATTACH_RULES` or `HIDDEN` catches and that are resources of their own. */
const DRAWN: readonly Pattern[] = [
  "api_gateway_rest_api",
  "apigatewayv2_api",
  "appsync_api",
  "appsync_graphql_api",
  "autoscaling_group",
  "bedrockagent_agent",
  "codepipeline",
  "dynamodb_global_table",
  "dynamodb_table",
  "efs_file_system",
  "eks_cluster",
  "grafana_workspace",
  "guardduty_detector",
  "lambda_capacity_provider",
  "lambda_function",
  "rds_cluster",
  "ses_domain_identity",
  "vpc_endpoint_service",
  "vpc_peering_connection",
];

export interface SharedRule {
  readonly type: Pattern;
  /** Types that use it, and which attributes of them name it, by their dotted path. */
  readonly users: readonly Pattern[];
  readonly at: RegExp;
  /** The users whose box it folds into when only one box uses it. The others only keep it apart. */
  readonly owners: readonly Pattern[];
  /** Types that name it for something else. */
  readonly except?: readonly Pattern[];
}

const shared = (
  type: Pattern,
  at: RegExp,
  owners: readonly Pattern[],
  otherUsers: readonly Pattern[] = [],
): SharedRule => ({ type, at, owners, users: [...owners, ...otherUsers] });

/**
 * Settings that others name and that several can share: in the box of their only user, or else a box
 * that each user uses. The first match wins.
 */
export const SHARED_RULES: readonly SharedRule[] = [
  {
    ...shared("security_group", /(?:^|\.)(?:\w+_)?security_groups?(?:_ids?)?$/, ["*"]),
    // Rules name the other side of a connection.
    except: ["security_group*", "vpc_security_group_*", "default_security_group"],
  },
  shared(
    "ecs_task_definition",
    /(?:^|\.)task_definition(?:_arn)?$/,
    ["ecs_service"],
    ["cloudwatch_event_target", "scheduler_schedule", "pipes_pipe", "ecs_task_set"],
  ),
  shared("ecs_capacity_provider", /capacity_providers?$/, ["ecs_cluster*", "ecs_service"]),
  shared("launch_template", /launch_template/, [
    "autoscaling_group",
    "instance",
    "eks_node_group",
    "batch_compute_environment",
    "ec2_fleet",
    "spot_fleet_request",
  ]),
  shared("ebs_volume", /^volume_id$/, ["volume_attachment"]),
  shared("launch_configuration", /^launch_configuration$/, ["autoscaling_group"]),
  shared("key_pair", /(?:^|\.)(?:key_name|ec2_ssh_key|ec2_key_pair)$/, [
    "instance",
    "launch_*",
    "eks_node_group",
    "batch_compute_environment",
    "spot_instance_request",
  ]),
  ...["lb", "alb"].map((lb) =>
    shared(`${lb}_target_group`, /(?:^|\.)target_group(?:_arn|\.arn)$/, [
      "lb_listener*",
      "alb_listener*",
    ]),
  ),
  shared("lb_trust_store", /trust_store_arn$/, ["lb_listener"]),
  ...(
    [
      ["db_parameter_group", ["db_instance", "rds_cluster*"]],
      ["rds_cluster_parameter_group", ["rds_cluster"]],
      ["db_option_group", ["db_instance"]],
      ["docdb_cluster_parameter_group", ["docdb_cluster"]],
      ["elasticache_parameter_group", ["elasticache_*"]],
      ["memorydb_parameter_group", ["memorydb_cluster"]],
      ["neptune_cluster_parameter_group", ["neptune_cluster"]],
      ["neptune_parameter_group", ["neptune_cluster*"]],
      ["redshift_parameter_group", ["redshift_cluster"]],
    ] as const
  ).map(([type, owners]) => shared(type, /(?:parameter|option)_group_name$/, owners)),
  shared("cloudfront_function", /function_arn$/, ["cloudfront_distribution"]),
  shared("cloudfront_origin_access_control", /origin_access_control_id$/, [
    "cloudfront_distribution",
  ]),
  shared("cloudfront_origin_access_identity", /origin_access_identity$/, [
    "cloudfront_distribution",
  ]),
  ...["cache_policy", "origin_request_policy", "response_headers_policy"].map((name) =>
    shared(`cloudfront_${name}`, new RegExp(`${name}_id$`), ["cloudfront_distribution"]),
  ),
  shared("cloudfront_realtime_log_config", /realtime_log_config_arn$/, ["cloudfront_distribution"]),
  shared("cloudfront_key_group", /trusted_key_groups$/, ["cloudfront_distribution"]),
  shared("cloudfront_public_key", /^items$/, ["cloudfront_key_group"]),
  shared("cloudfront_key_value_store", /^key_value_store_associations$/, ["cloudfront_function"]),
  shared("cloudfront_vpc_origin", /vpc_origin_id$/, ["cloudfront_distribution"]),
  ...["wafv2_ip_set", "wafv2_regex_pattern_set", "wafv2_rule_group"].map((type) =>
    shared(type, /(?:^|\.)arn$/, ["wafv2_web_acl", "wafv2_rule_group", "wafv2_web_acl_rule*"]),
  ),
  shared("lambda_layer_version", /^layers$/, ["lambda_function"]),
  shared("lambda_code_signing_config", /^code_signing_config_arn$/, ["lambda_function"]),
  shared("api_gateway_client_certificate", /^client_certificate_id$/, ["api_gateway_stage"]),
  shared("api_gateway_vpc_link", /(?:^|\.)connection_id$/, ["api_gateway_integration"]),
  shared("apigatewayv2_vpc_link", /(?:^|\.)connection_id$/, ["apigatewayv2_integration"]),
  shared("service_discovery_service", /service_registries\.registry_arn$/, ["ecs_service"]),
  shared("sagemaker_endpoint_configuration", /^endpoint_config_name$/, ["sagemaker_endpoint"]),
  shared("ses_configuration_set", /configuration_set/, ["ses*", "cognito_user_pool"]),
  shared("scheduler_schedule_group", /^group_name$/, ["scheduler_schedule"]),
];

/** Target groups that traffic swaps between: they stay boxes, as a deployment moves one to the other. */
export const SWAPPED: readonly (readonly [Pattern, readonly string[]])[] = [
  ["codedeploy_deployment_group", ["load_balancer_info.target_group_pair_info.target_group.name"]],
  ["ecs_service", ["load_balancer.advanced_configuration.alternate_target_group_arn"]],
];

export type Role =
  | { readonly role: "draw" }
  | { readonly role: "hide" }
  | { readonly role: "attach"; readonly rule: AttachRule }
  | { readonly role: "share"; readonly rule: SharedRule };

/** How a type of the AWS provider appears. One in no table is drawn. */
export function roleOf(type: string): Role {
  if (matchesAny(DRAWN, type)) return { role: "draw" };
  const share = SHARED_RULES.find((rule) => matches(rule.type, type));
  if (share !== undefined) return { role: "share", rule: share };
  if (matchesAny(HIDDEN, type)) return { role: "hide" };
  const setting = ATTACH_RULES.find((rule) => matches(rule.type, type));
  return setting === undefined ? { role: "draw" } : { role: "attach", rule: setting };
}

const ruleOf = (type: string) => KIND_RULES.find(([pattern]) => matches(pattern, type));

export const kindOf = (type: string): ElementKind => ruleOf(type)?.[1] ?? "resource";

export const iconOf = (type: string): Icon | undefined => ruleOf(type)?.[2];
