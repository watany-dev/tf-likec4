import type { Edge, EdgeKind } from "./ir.js";
import type { Pattern } from "./registry.js";

/** A relation that the attributes of one block tell, by dotted paths; no paths for the block itself. */
export interface RelationRule {
  readonly type: Pattern;
  readonly from: readonly string[];
  readonly to: readonly string[];
  readonly kind: EdgeKind;
  readonly via: Edge["via"];
  /** For an attribute that names a target without saying that it is used. */
  readonly confidence?: "medium";
  /** What the far end can be, where the attributes name other things too. */
  readonly targets?: readonly Pattern[];
  /** What the near end can be, where the attributes name other things too. */
  readonly sources?: readonly Pattern[];
  /** What the attributes of the far end name that is no end. */
  readonly except?: readonly Pattern[];
  /**
   * For a key in an attribute that the provider's schema gives objects, even if it is written as a block.
   * The plan JSON lists the references of the whole attribute and not their keys.
   */
  readonly unplaced?: Unplaced;
  /** An attribute that says the far end better: the rule holds when it names none. */
  readonly unless?: string;
  /** The value that an attribute has when the rule holds. */
  readonly when?: readonly [attribute: string, value: string];
}

export interface Unplaced {
  /** Matches the references that the key can have, as `<block type with aws_>.<attribute>`. */
  readonly names: RegExp;
  /** The key can also have the ARN of a target as text, which the plan JSON does not list. */
  readonly literal?: true;
}

type Ends = readonly string[];
const SELF: Ends = [];

const event = (type: Pattern, from: Ends, to: Ends): RelationRule => ({
  type,
  from,
  to,
  kind: "trigger",
  via: "event-source",
});
const route = (type: Pattern, from: Ends, to: Ends): RelationRule => ({
  type,
  from,
  to,
  kind: "route",
  via: "integration",
});
const ref = (
  type: Pattern,
  kind: EdgeKind,
  to: Ends,
  rest: Partial<Pick<RelationRule, "from" | "confidence" | "targets" | "unplaced" | "via">> = {},
): RelationRule => ({ type, from: SELF, to, kind, via: "ref", ...rest });

const connect = (type: Pattern, from: Ends, to: Ends): RelationRule => ({
  type,
  from,
  to,
  kind: "connect",
  via: "security-group",
  confidence: "medium",
});

/** An event target: for a cluster, the task that runs in it. */
const ecsTarget = (
  type: Pattern,
  from: Ends,
  arn: string,
  ecs: string,
): readonly RelationRule[] => {
  const task = `${ecs}.task_definition_arn`;
  return [
    event(type, from, [task]),
    { ...event(type, from, [arn]), unless: task },
    { ...event(type, [arn], [task]), kind: "hosts", via: "ref", sources: ["ecs_cluster"] },
  ];
};

const EVENTS: readonly RelationRule[] = [
  event("lambda_event_source_mapping", ["event_source_arn"], ["function_name"]),
  event("sns_topic_subscription", ["topic_arn"], ["endpoint"]),
  ...ecsTarget("cloudwatch_event_target", ["rule"], "arn", "ecs_target"),
  event("cloudwatch_event_rule", ["event_bus_name"], SELF),
  ...ecsTarget("scheduler_schedule", SELF, "target.arn", "target.ecs_parameters"),
  event("pipes_pipe", ["source"], SELF),
  ...ecsTarget("pipes_pipe", SELF, "target", "target_parameters.ecs_task_parameters"),
  event(
    "s3_bucket_notification",
    ["bucket"],
    ["lambda_function.lambda_function_arn", "queue.queue_arn", "topic.topic_arn"],
  ),
  event(
    "lambda_function_event_invoke_config",
    ["function_name"],
    ["destination_config.on_success.destination", "destination_config.on_failure.destination"],
  ),
  event("dynamodb_kinesis_streaming_destination", ["table_name"], ["stream_arn"]),
  event(
    "kinesis_firehose_delivery_stream",
    ["kinesis_source_configuration.kinesis_stream_arn"],
    SELF,
  ),
  event("iot_topic_rule", SELF, [
    "lambda.function_arn",
    "sqs.queue_url",
    "sns.target_arn",
    "kinesis.stream_name",
    "firehose.delivery_stream_name",
    "dynamodb.table_name",
    "dynamodbv2.put_item.table_name",
    "s3.bucket_name",
    "step_functions.state_machine_name",
  ]),
  event("ses_receipt_rule", SELF, [
    "lambda_action.function_arn",
    "s3_action.bucket_name",
    "sns_action.topic_arn",
  ]),
  event("codecommit_trigger", ["repository_name"], ["trigger.destination_arn"]),
  event("glue_trigger", SELF, ["actions.job_name", "actions.crawler_name"]),
  event("autoscaling_lifecycle_hook", ["autoscaling_group_name"], ["notification_target_arn"]),
  event("autoscaling_notification", ["group_names"], ["topic_arn"]),
];

const ROUTES: readonly RelationRule[] = [
  route("apigatewayv2_integration", ["api_id"], ["integration_uri", "request_parameters"]),
  route("api_gateway_integration", ["rest_api_id"], ["uri", "request_templates"]),
  route(
    "appsync_datasource",
    ["api_id"],
    [
      "lambda_config.function_arn",
      "dynamodb_config.table_name",
      "event_bridge_config.event_bus_arn",
      "http_config.endpoint",
      "opensearchservice_config.endpoint",
      "relational_database_config.http_endpoint_config.db_cluster_identifier",
    ],
  ),
  route("cloudfront_distribution", SELF, ["origin.domain_name"]),
  route("cloudfront_vpc_origin", SELF, ["vpc_origin_endpoint_config.arn"]),
  ...["lb_listener", "alb_listener"].flatMap((type) => [
    route(
      type,
      ["load_balancer_arn"],
      ["default_action.target_group_arn", "default_action.forward.target_group.arn"],
    ),
    route(
      `${type}_rule`,
      ["listener_arn"],
      ["action.target_group_arn", "action.forward.target_group.arn"],
    ),
  ]),
  ...["lb_target_group_attachment", "alb_target_group_attachment"].map((type) =>
    route(type, ["target_group_arn"], ["target_id"]),
  ),
  route("elb", SELF, ["instances"]),
  route("elb_attachment", ["elb"], ["instance"]),
  route("ecs_service", ["load_balancer.target_group_arn", "load_balancer.elb_name"], SELF),
  route("autoscaling_group", ["target_group_arns", "load_balancers"], SELF),
  route("autoscaling_attachment", ["lb_target_group_arn", "elb"], ["autoscaling_group_name"]),
  route(
    "autoscaling_traffic_source_attachment",
    ["traffic_source.identifier"],
    ["autoscaling_group_name"],
  ),
  route("api_gateway_vpc_link", SELF, ["target_arns"]),
  // The records that prove a domain's owner to a certificate lead nowhere.
  {
    ...route("route53_record", ["zone_id"], ["alias.name", "records"]),
    except: ["acm_certificate"],
  },
  route(
    "globalaccelerator_endpoint_group",
    ["listener_arn"],
    ["endpoint_configuration.endpoint_id"],
  ),
  route("db_proxy_target", ["db_proxy_name"], ["db_cluster_identifier", "db_instance_identifier"]),
];

const alarmActions = ["alarm_actions", "ok_actions", "insufficient_data_actions"];

const REFS: readonly RelationRule[] = [
  ...["apigatewayv2_authorizer", "api_gateway_authorizer"].map((type) =>
    ref(type, "invoke", ["authorizer_uri"], {
      from: [type === "api_gateway_authorizer" ? "rest_api_id" : "api_id"],
    }),
  ),
  ref("appsync_graphql_api", "invoke", [
    "lambda_authorizer_config.authorizer_uri",
    "additional_authentication_provider.lambda_authorizer_config.authorizer_uri",
  ]),
  ref("appsync_api", "invoke", [
    "event_config.auth_provider.lambda_authorizer_config.authorizer_uri",
  ]),
  ref("cloudfront_distribution", "invoke", [
    "default_cache_behavior.lambda_function_association.lambda_arn",
    "ordered_cache_behavior.lambda_function_association.lambda_arn",
  ]),
  ref("cognito_user_pool", "invoke", ["lambda_config"], { targets: ["lambda_function"] }),
  ref("secretsmanager_secret_rotation", "invoke", ["rotation_lambda_arn"], {
    from: ["secret_id"],
  }),
  ref("config_config_rule", "invoke", ["source.source_identifier"], {
    targets: ["lambda_function"],
  }),
  ref("sfn_state_machine", "invoke", ["definition"], {
    targets: [
      "lambda_function",
      "sfn_state_machine",
      "ecs_task_definition",
      "batch_job_queue",
      "glue_job",
      "codebuild_project",
    ],
  }),
  ref("sfn_state_machine", "uses", ["definition"], { confidence: "medium" }),
  ref("pipes_pipe", "invoke", ["enrichment"]),
  ref("bedrockagent_agent_action_group", "invoke", ["action_group_executor.lambda"], {
    from: ["agent_id"],
  }),
  ref("bedrockagent_agent", "invoke", ["prompt_override_configuration.override_lambda"], {
    unplaced: { names: /^aws_lambda_(?:function|alias|version)\./, literal: true },
  }),
  ref("kinesis_firehose_delivery_stream", "invoke", [
    "extended_s3_configuration.processing_configuration.processors.parameters.parameter_value",
  ]),

  ref(
    "bedrockagent_data_source",
    "read",
    ["data_source_configuration.s3_configuration.bucket_arn"],
    { from: ["knowledge_base_id"] },
  ),
  ref("glue_crawler", "read", ["s3_target.path", "dynamodb_target.path"]),
  ref("ecs_task_definition", "read", [
    "container_definitions.secrets.valueFrom",
    "container_definitions.repositoryCredentials.credentialsParameter",
  ]),

  ref("codepipeline", "readwrite", ["artifact_store.location"]),

  ref("cloudwatch_metric_alarm", "trigger", alarmActions),
  ref("cloudwatch_composite_alarm", "trigger", alarmActions),
  ref("db_event_subscription", "trigger", ["sns_topic"]),
  ref("chatbot_*", "trigger", SELF, { from: ["sns_topic_arns"] }),
  ref("config_remediation_configuration", "trigger", ["target_id"], {
    from: ["config_rule_name"],
  }),

  ref("cloudwatch_metric_alarm", "monitor", ["dimensions", "metric_query.metric.dimensions"]),
  ref("cloudwatch_composite_alarm", "monitor", ["alarm_rule"]),
  ref("cloudwatch_dashboard", "monitor", ["dashboard_body"]),
  ref("db_event_subscription", "monitor", ["source_ids"]),

  ref("codedeploy_deployment_group", "deploy", ["ecs_service.service_name", "autoscaling_groups"], {
    from: ["app_name"],
  }),
  ref("ecs_service", "hosts", SELF, { from: ["cluster"] }),

  ref("lambda_function", "write", ["dead_letter_config.target_arn"]),
  ref("cloudwatch_event_target", "write", ["dead_letter_config.arn"], { from: ["rule"] }),
  ref("scheduler_schedule", "write", ["target.dead_letter_config.arn"]),
  ref("sqs_queue", "write", ["redrive_policy"]),
  ref("sqs_queue_redrive_policy", "write", ["redrive_policy"], { from: ["queue_url"] }),
  ref("sns_topic_subscription", "write", ["redrive_policy"], { from: ["topic_arn"] }),
  ref("kinesis_firehose_delivery_stream", "write", [
    "extended_s3_configuration.bucket_arn",
    "extended_s3_configuration.s3_backup_configuration.bucket_arn",
    "redshift_configuration.cluster_jdbcurl",
    "redshift_configuration.s3_configuration.bucket_arn",
    "elasticsearch_configuration.domain_arn",
    "elasticsearch_configuration.s3_configuration.bucket_arn",
    "opensearch_configuration.domain_arn",
    "opensearch_configuration.s3_configuration.bucket_arn",
    "opensearchserverless_configuration.collection_endpoint",
    "opensearchserverless_configuration.s3_configuration.bucket_arn",
    "http_endpoint_configuration.s3_configuration.bucket_arn",
    "splunk_configuration.s3_configuration.bucket_arn",
  ]),
  ref("athena_workgroup", "write", ["configuration.result_configuration.output_location"]),
  ref("cloudfront_distribution", "write", ["logging_config.bucket"]),
  ref("cloudtrail", "write", ["s3_bucket_name"]),
  ref("config_delivery_channel", "write", ["s3_bucket_name"]),
  ref("flow_log", "write", ["log_destination"], { from: ["vpc_id", "subnet_id"] }),
  ref("lb", "write", ["access_logs.bucket", "connection_logs.bucket", "health_check_logs.bucket"]),
  ref("alb", "write", ["access_logs.bucket", "connection_logs.bucket"]),
  ref("s3_bucket_logging", "write", ["target_bucket"], { from: ["bucket"] }),
  ref("s3_bucket_replication_configuration", "write", ["rule.destination.bucket"], {
    from: ["bucket"],
  }),
  ref("s3_bucket_inventory", "write", ["destination.bucket.bucket_arn"], { from: ["bucket"] }),
  ref("synthetics_canary", "write", ["artifact_s3_location"]),
  ref("wafv2_web_acl_logging_configuration", "write", ["log_destination_configs"], {
    from: ["resource_arn"],
  }),

  ref("ecs_task_definition", "uses", [
    "container_definitions.image",
    "volume.efs_volume_configuration.file_system_id",
  ]),
  ref("lambda_function", "uses", ["image_uri", "file_system_config.arn"]),
  ref("apprunner_service", "uses", ["source_configuration.image_repository.image_identifier"]),
  ref("batch_job_queue", "uses", [
    "compute_environments",
    "compute_environment_order.compute_environment",
  ]),
  ref("cloudwatch_event_target", "uses", ["batch_target.job_definition"], { from: ["rule"] }),
  ref("ecs_capacity_provider", "uses", ["auto_scaling_group_provider.auto_scaling_group_arn"]),
  ref("cloudfront_distribution", "uses", ["web_acl_id", "viewer_certificate.acm_certificate_arn"]),
  ...["lb_listener", "alb_listener"].map((type) =>
    ref(type, "uses", ["certificate_arn", "default_action.authenticate_cognito.user_pool_arn"], {
      from: ["load_balancer_arn"],
    }),
  ),
  ref("lb_listener_certificate", "uses", ["certificate_arn"], { from: ["listener_arn"] }),
  ref("api_gateway_authorizer", "uses", ["provider_arns"], { from: ["rest_api_id"] }),
  ref("apigatewayv2_authorizer", "uses", ["jwt_configuration"], {
    from: ["api_id"],
    targets: ["cognito_user_pool"],
  }),
  ref("appsync_graphql_api", "uses", [
    "user_pool_config.user_pool_id",
    "additional_authentication_provider.user_pool_config.user_pool_id",
  ]),
  ref("appsync_api", "uses", ["event_config.auth_provider.cognito_config.user_pool_id"]),
  ref("cognito_identity_pool", "uses", ["cognito_identity_providers.provider_name"]),
  ref("kendra_index", "uses", [
    "user_token_configurations.jwt_token_type_configuration.url",
    "user_token_configurations.jwt_token_type_configuration.secrets_manager_arn",
  ]),
  ref("wafv2_web_acl_association", "uses", ["web_acl_arn"], { from: ["resource_arn"] }),
  ref("bedrockagent_agent_knowledge_base_association", "uses", ["knowledge_base_id"], {
    from: ["agent_id"],
  }),
  ref("bedrockagent_knowledge_base", "uses", ["storage_configuration"]),
  // The portfolio has the product; the arrow is from the product, as in cdk-likec4.
  ref("servicecatalog_product_portfolio_association", "uses", ["portfolio_id"], {
    from: ["product_id"],
  }),
  ref(
    "codedeploy_deployment_group",
    "uses",
    [
      "load_balancer_info.target_group_info.name",
      "load_balancer_info.target_group_pair_info.target_group.name",
    ],
    { from: ["app_name"] },
  ),
  ref("db_instance", "uses", ["replicate_source_db"]),
  ref("db_instance", "uses", ["username", "password", "password_wo"], {
    targets: ["secretsmanager_secret"],
  }),
  ref("rds_cluster", "uses", ["master_username", "master_password", "master_password_wo"], {
    targets: ["secretsmanager_secret"],
  }),
  ref("fsx_data_repository_association", "uses", ["file_system_id"]),
  ref("fsx_ontap_storage_virtual_machine", "uses", ["file_system_id"]),
  ref("fsx_ontap_volume", "uses", ["storage_virtual_machine_id"]),
  ref("fsx_openzfs_snapshot", "uses", ["volume_id"]),
  ref("fsx_openzfs_volume", "uses", ["parent_volume_id"]),
  ref("fsx_s3_access_point_attachment", "uses", [
    "ontap_configuration.volume_id",
    "openzfs_configuration.volume_id",
  ]),
  ref("db_proxy", "uses", ["auth.secret_arn"]),
  ref("ssm_parameter", "uses", ["value"]),
  ref("ecs_task_definition", "uses", ["container_definitions.environment.value"], {
    via: "env",
    confidence: "medium",
  }),
  ref("lambda_function", "uses", ["environment.variables"], { via: "env", confidence: "medium" }),
  ref("codebuild_project", "uses", ["environment.environment_variable.value"], {
    via: "env",
    confidence: "medium",
  }),
  ref("synthetics_canary", "uses", ["run_config.environment_variables"], {
    via: "env",
    confidence: "medium",
  }),
  // A definition that cannot be read: it names what its containers use, not how.
  ref("ecs_task_definition", "uses", ["container_definitions"], { confidence: "medium" }),
];

/** A security group, or an attribute that names one, such as `cluster_security_group_id` of an EKS cluster. */
const SECURITY_GROUP: Unplaced = { names: /security_group/ };

const SECURITY_GROUPS: readonly RelationRule[] = [
  {
    ...connect("security_group_rule", ["source_security_group_id"], ["security_group_id"]),
    when: ["type", "ingress"],
  },
  {
    ...connect("security_group_rule", ["security_group_id"], ["source_security_group_id"]),
    when: ["type", "egress"],
  },
  { ...connect("security_group", ["ingress.security_groups"], SELF), unplaced: SECURITY_GROUP },
  { ...connect("security_group", SELF, ["egress.security_groups"]), unplaced: SECURITY_GROUP },
  connect(
    "vpc_security_group_ingress_rule",
    ["referenced_security_group_id"],
    ["security_group_id"],
  ),
  connect(
    "vpc_security_group_egress_rule",
    ["security_group_id"],
    ["referenced_security_group_id"],
  ),
];

/** In priority order, as `onePerDirection` reads relations; what IAM allows is between the groups. */
export const RULES_BEFORE_IAM: readonly RelationRule[] = [...EVENTS, ...ROUTES];
export const RULES_AFTER_IAM: readonly RelationRule[] = REFS;
export const SECURITY_GROUP_RULES: readonly RelationRule[] = SECURITY_GROUPS;
