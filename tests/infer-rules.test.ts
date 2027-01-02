import { describe, expect, it } from "vite-plus/test";
import type { Json } from "../src/core/ir.js";
import { generate } from "./output-contract.js";
import { arrows, elementsOf, planOf } from "./plans.js";
import { resources, tell } from "./relate.js";

/** The relations of blocks by `<type>.<name>`, each with its arguments. */
const relationsOf = (blocks: Readonly<Record<string, string>>) => tell(resources(blocks)).relations;

const TOKEN_KEY_IN_SECRET = `user_token_configurations {
    jwt_token_type_configuration {
      key_location = "SECRET_MANAGER"
      secrets_manager_arn = aws_secretsmanager_secret.jwt.arn
    }
  }`;

describe("rules that name both ends in one block", () => {
  it.each<[string, Readonly<Record<string, string>>, readonly string[]]>([
    [
      "an SNS topic with a queue and a dead-letter queue",
      {
        "sns_topic.a": "",
        "sqs_queue.b": "",
        "sqs_queue.dead": "",
        "sns_topic_subscription.s": `topic_arn = aws_sns_topic.a.arn
  endpoint = aws_sqs_queue.b.arn
  redrive_policy = jsonencode({ deadLetterTargetArn = aws_sqs_queue.dead.arn })`,
      },
      [
        "snsTopicA trigger sqsQueueB (event-source, high)",
        "snsTopicA write sqsQueueDead (ref, high)",
      ],
    ],
    [
      "a rule on a bus with two targets",
      {
        "cloudwatch_event_bus.bus": 'name = "bus"',
        "cloudwatch_event_rule.r": "event_bus_name = aws_cloudwatch_event_bus.bus.name",
        "lambda_function.f": "",
        "sfn_state_machine.m": "",
        "cloudwatch_event_target.f": `rule = aws_cloudwatch_event_rule.r.name
  arn = aws_lambda_function.f.arn`,
        "cloudwatch_event_target.m": `rule = aws_cloudwatch_event_rule.r.name
  arn = aws_sfn_state_machine.m.arn`,
      },
      [
        "cloudwatchEventBusBus trigger cloudwatchEventRuleR (event-source, high)",
        "cloudwatchEventRuleR trigger lambdaFunctionF (event-source, high)",
        "cloudwatchEventRuleR trigger sfnStateMachineM (event-source, high)",
      ],
    ],
    [
      "a rule that runs a task in a cluster",
      {
        "cloudwatch_event_rule.r": "",
        "ecs_cluster.c": 'name = "c"',
        "ecs_task_definition.t": "",
        "ecs_service.s": "task_definition = aws_ecs_task_definition.t.arn",
        "cloudwatch_event_target.t": `rule = aws_cloudwatch_event_rule.r.name
  arn = aws_ecs_cluster.c.arn
  ecs_target {
    task_definition_arn = aws_ecs_task_definition.t.arn
  }`,
      },
      [
        "cloudwatchEventRuleR trigger ecsTaskDefinitionT (event-source, high)",
        "ecsClusterC hosts ecsTaskDefinitionT (ref, high)",
        "ecsServiceS uses ecsTaskDefinitionT (ref, high)",
      ],
    ],
    [
      "a bucket's notifications",
      {
        "s3_bucket.b": "",
        "lambda_function.f": "",
        "sqs_queue.q": "",
        "s3_bucket_notification.n": `bucket = aws_s3_bucket.b.id
  lambda_function {
    lambda_function_arn = aws_lambda_function.f.arn
  }
  queue {
    queue_arn = aws_sqs_queue.q.arn
  }`,
      },
      [
        "s3BucketB trigger lambdaFunctionF (event-source, high)",
        "s3BucketB trigger sqsQueueQ (event-source, high)",
      ],
    ],
    [
      "a load balancer, its target group and an instance",
      {
        "lb.a": "",
        "lb_target_group.g": "",
        "instance.i": "",
        "lb_listener.l": `load_balancer_arn = aws_lb.a.arn
  default_action {
    type = "forward"
    target_group_arn = aws_lb_target_group.g.arn
  }`,
        "lb_target_group_attachment.i": `target_group_arn = aws_lb_target_group.g.arn
  target_id = aws_instance.i.id`,
      },
      ["lbA route instanceI (integration, high)"],
    ],
    [
      "an HTTP API with a function and its authorizer",
      {
        "apigatewayv2_api.a": "",
        "lambda_function.f": "",
        "lambda_function.auth": "",
        "apigatewayv2_integration.f": `api_id = aws_apigatewayv2_api.a.id
  integration_uri = aws_lambda_function.f.invoke_arn`,
        "apigatewayv2_authorizer.x": `api_id = aws_apigatewayv2_api.a.id
  authorizer_uri = aws_lambda_function.auth.invoke_arn`,
      },
      [
        "apigatewayv2ApiA invoke lambdaFunctionAuth (ref, high)",
        "apigatewayv2ApiA route lambdaFunctionF (integration, high)",
      ],
    ],
    [
      "an event API with a user pool among its ways to sign in",
      {
        "cognito_user_pool.users": 'name = "users"',
        "appsync_api.events": `name = "events"
  event_config {
    auth_provider {
      auth_type = "API_KEY"
    }
    auth_provider {
      auth_type = "AMAZON_COGNITO_USER_POOLS"
      cognito_config {
        user_pool_id = aws_cognito_user_pool.users.id
        aws_region = "ap-northeast-1"
      }
    }
  }`,
      },
      ["appsyncApiEvents uses cognitoUserPoolUsers (ref, high)"],
    ],
    [
      "an event API with a function among its ways to sign in",
      {
        "lambda_function.auth": "",
        "cognito_user_pool.users": 'name = "users"',
        "appsync_api.events": `name = "events"
  event_config {
    auth_provider {
      auth_type = "AMAZON_COGNITO_USER_POOLS"
      cognito_config {
        user_pool_id = aws_cognito_user_pool.users.id
        aws_region = "ap-northeast-1"
      }
    }
    auth_provider {
      auth_type = "AWS_LAMBDA"
      lambda_authorizer_config {
        authorizer_uri = aws_lambda_function.auth.arn
      }
    }
  }`,
      },
      [
        "appsyncApiEvents uses cognitoUserPoolUsers (ref, high)",
        "appsyncApiEvents invoke lambdaFunctionAuth (ref, high)",
      ],
    ],
    [
      "a GraphQL API whose function lets its callers in",
      {
        "lambda_function.auth": "",
        "appsync_graphql_api.orders": `name = "orders"
  authentication_type = "AWS_LAMBDA"
  lambda_authorizer_config {
    authorizer_uri = aws_lambda_function.auth.arn
  }`,
      },
      ["appsyncGraphqlApiOrders invoke lambdaFunctionAuth (ref, high)"],
    ],
    [
      "a GraphQL API with a user pool, and a function as another way to sign in",
      {
        "lambda_function.auth": "",
        "cognito_user_pool.users": 'name = "users"',
        "appsync_graphql_api.orders": `name = "orders"
  authentication_type = "AMAZON_COGNITO_USER_POOLS"
  user_pool_config {
    user_pool_id = aws_cognito_user_pool.users.id
    default_action = "ALLOW"
  }
  additional_authentication_provider {
    authentication_type = "AWS_LAMBDA"
    lambda_authorizer_config {
      authorizer_uri = aws_lambda_function.auth.arn
    }
  }`,
      },
      [
        "appsyncGraphqlApiOrders uses cognitoUserPoolUsers (ref, high)",
        "appsyncGraphqlApiOrders invoke lambdaFunctionAuth (ref, high)",
      ],
    ],
    [
      "an alarm, what it is on and what it tells",
      {
        "sqs_queue.dead": 'name = "dead"',
        "sns_topic.t": "",
        "cloudwatch_metric_alarm.a": `alarm_actions = [aws_sns_topic.t.arn]
  dimensions = { QueueName = aws_sqs_queue.dead.name }`,
      },
      [
        "cloudwatchMetricAlarmA trigger snsTopicT (ref, high)",
        "cloudwatchMetricAlarmA monitor sqsQueueDead (ref, high)",
      ],
    ],
    [
      "a function with an environment, a dead-letter queue and a file system",
      {
        "dynamodb_table.t": "",
        "sqs_queue.dead": "",
        "efs_file_system.fs": "",
        "efs_access_point.p": "file_system_id = aws_efs_file_system.fs.id",
        "lambda_function.f": `environment {
    variables = { TABLE = aws_dynamodb_table.t.name }
  }
  dead_letter_config {
    target_arn = aws_sqs_queue.dead.arn
  }
  file_system_config {
    arn = aws_efs_access_point.p.arn
  }`,
      },
      [
        "lambdaFunctionF uses dynamodbTableT (env, medium)",
        "lambdaFunctionF uses efsFileSystemFs (ref, high)",
        "lambdaFunctionF write sqsQueueDead (ref, high)",
      ],
    ],
    [
      "a state machine by its definition",
      {
        "lambda_function.f": "",
        "sns_topic.t": "",
        "sfn_state_machine.m": `definition = jsonencode({ States = {
    A = { Resource = aws_lambda_function.f.arn }
    B = { Resource = "arn:aws:states:::sns:publish", Parameters = { TopicArn = aws_sns_topic.t.arn } }
  } })`,
      },
      [
        "sfnStateMachineM invoke lambdaFunctionF (ref, high)",
        "sfnStateMachineM uses snsTopicT (ref, medium)",
      ],
    ],
    [
      "an agent with the function that parses the output of its model",
      {
        "lambda_function.parser": "",
        "lambda_function.named": "",
        "bedrockagent_agent.a": `prompt_override_configuration = [{
    override_lambda = aws_lambda_function.parser.arn
    prompt_configurations = [{
      base_prompt_template = "Ask \${aws_lambda_function.named.function_name}"
    }]
  }]`,
      },
      ["bedrockagentAgentA invoke lambdaFunctionParser (ref, high)"],
    ],
    [
      "a distribution with a bucket, a certificate and a firewall",
      {
        "s3_bucket.site": "",
        "acm_certificate.c": "",
        "wafv2_web_acl.w": "",
        "cloudfront_distribution.d": `web_acl_id = aws_wafv2_web_acl.w.arn
  origin {
    domain_name = aws_s3_bucket.site.bucket_regional_domain_name
  }
  viewer_certificate {
    acm_certificate_arn = aws_acm_certificate.c.arn
  }`,
      },
      [
        "cloudfrontDistributionD uses acmCertificateC (ref, high)",
        "cloudfrontDistributionD route s3BucketSite (integration, high)",
        "cloudfrontDistributionD uses wafv2WebAclW (ref, high)",
      ],
    ],
    [
      "a search index and the user pool whose keys prove its users' tokens",
      {
        "cognito_user_pool.users": 'name = "users"',
        "kendra_index.docs": `user_token_configurations {
    jwt_token_type_configuration {
      key_location = "URL"
      url = "https://\${aws_cognito_user_pool.users.endpoint}/.well-known/jwks.json"
    }
  }`,
      },
      ["kendraIndexDocs uses cognitoUserPoolUsers (ref, high)"],
    ],
    [
      "a search index and the secret whose key proves its users' tokens",
      { "secretsmanager_secret.jwt": "", "kendra_index.docs": TOKEN_KEY_IN_SECRET },
      ["kendraIndexDocs uses secretsmanagerSecretJwt (ref, high)"],
    ],
    [
      "a search index whose role may read the secret whose key proves its users' tokens",
      {
        "secretsmanager_secret.jwt": "",
        "iam_role.index": "",
        "iam_role_policy.index": `role = aws_iam_role.index.id
  policy = jsonencode({ Statement = [{
    Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = aws_secretsmanager_secret.jwt.arn
  }] })`,
        "kendra_index.docs": `role_arn = aws_iam_role.index.arn
  ${TOKEN_KEY_IN_SECRET}`,
      },
      ["kendraIndexDocs read secretsmanagerSecretJwt (iam, high)"],
    ],
    [
      "Service Catalog products in a portfolio",
      {
        "servicecatalog_portfolio.p": "",
        "servicecatalog_product.db": "",
        "servicecatalog_product.web": "",
        "servicecatalog_product_portfolio_association.db": `portfolio_id = aws_servicecatalog_portfolio.p.id
  product_id = aws_servicecatalog_product.db.id`,
        "servicecatalog_product_portfolio_association.web": `portfolio_id = aws_servicecatalog_portfolio.p.id
  product_id = aws_servicecatalog_product.web.id`,
      },
      [
        "servicecatalogProductDb uses servicecatalogPortfolioP (ref, high)",
        "servicecatalogProductWeb uses servicecatalogPortfolioP (ref, high)",
      ],
    ],
  ])("%s", (_, blocks, relations) => {
    expect(relationsOf(blocks)).toEqual(relations);
  });
});

describe.each(["lb", "alb"])("a load balancer by the type aws_%s", (lb) => {
  it("has the same relations by either name of its type", () => {
    expect(
      relationsOf({
        [`${lb}.a`]: `access_logs {
    bucket = aws_s3_bucket.access.id
  }
  health_check_logs {
    bucket = aws_s3_bucket.health.id
  }`,
        "s3_bucket.access": "",
        "s3_bucket.health": "",
        "acm_certificate.first": "",
        "acm_certificate.more": "",
        "instance.i": "",
        [`${lb}_listener.l`]: `load_balancer_arn = aws_${lb}.a.arn
  certificate_arn = aws_acm_certificate.first.arn
  default_action {
    target_group_arn = aws_${lb}_target_group.g.arn
  }`,
        [`${lb}_listener_certificate.more`]: `listener_arn = aws_${lb}_listener.l.arn
  certificate_arn = aws_acm_certificate.more.arn`,
        [`${lb}_target_group.g`]: "",
        [`${lb}_target_group_attachment.i`]: `target_group_arn = aws_${lb}_target_group.g.arn
  target_id = aws_instance.i.id`,
      }),
    ).toEqual([
      `${lb}A uses acmCertificateFirst (ref, high)`,
      `${lb}A uses acmCertificateMore (ref, high)`,
      `${lb}A route instanceI (integration, high)`,
      `${lb}A write s3BucketAccess (ref, high)`,
      `${lb}A write s3BucketHealth (ref, high)`,
    ]);
  });
});

describe("parts of an FSx file system", () => {
  const FS = { "fsx_ontap_file_system.a": "", "fsx_ontap_file_system.b": "" };
  const svmOf = (id: string) => {
    const { model, relations } = tell(
      `variable "first" {\n}\n${resources({ ...FS, "fsx_ontap_storage_virtual_machine.svm": `file_system_id = ${id}` })}`,
    );
    return { boxes: elementsOf(model).map(({ id: box }) => box), relations };
  };

  it("use nothing in the box of their file system", () => {
    expect(svmOf("aws_fsx_ontap_file_system.a.id")).toEqual({
      boxes: ["fsxOntapFileSystemA", "fsxOntapFileSystemB"],
      relations: [],
    });
  });

  it("use each file system that may be theirs from a box of their own", () => {
    expect(
      svmOf("var.first ? aws_fsx_ontap_file_system.a.id : aws_fsx_ontap_file_system.b.id"),
    ).toEqual({
      boxes: ["fsxOntapFileSystemA", "fsxOntapFileSystemB", "fsxOntapStorageVirtualMachineSvm"],
      relations: [
        "fsxOntapStorageVirtualMachineSvm uses fsxOntapFileSystemA (ref, medium)",
        "fsxOntapStorageVirtualMachineSvm uses fsxOntapFileSystemB (ref, medium)",
      ],
    });
  });

  const volumeOfEither = (one: string, other: string) => {
    const SVM = "fsx_ontap_storage_virtual_machine";
    const { model, relations } = tell(
      `variable "first" {\n}\n${resources({
        ...FS,
        [`${SVM}.one`]: `file_system_id = ${one}`,
        [`${SVM}.other`]: `file_system_id = ${other}`,
        "fsx_ontap_volume.data": `storage_virtual_machine_id = var.first ? aws_${SVM}.one.id : aws_${SVM}.other.id`,
      })}`,
    );
    return { boxes: elementsOf(model).map(({ id: box }) => box), relations };
  };

  it("use each box that the part that may be theirs is in", () => {
    expect(volumeOfEither("aws_fsx_ontap_file_system.a.id", '"fs-0123456789abcdef0"')).toEqual({
      boxes: [
        "fsxOntapFileSystemA",
        "fsxOntapFileSystemB",
        "fsxOntapStorageVirtualMachineOther",
        "fsxOntapVolumeData",
      ],
      relations: [
        "fsxOntapVolumeData uses fsxOntapFileSystemA (ref, medium)",
        "fsxOntapVolumeData uses fsxOntapStorageVirtualMachineOther (ref, medium)",
      ],
    });
  });

  it("are in the one box that all the parts that may be theirs are in", () => {
    const a = "aws_fsx_ontap_file_system.a.id";
    expect(volumeOfEither(a, a)).toEqual({
      boxes: ["fsxOntapFileSystemA", "fsxOntapFileSystemB"],
      relations: [],
    });
  });
});

describe("volumes of FSx for OpenZFS file systems, their access points and snapshots", () => {
  const FS = { "fsx_openzfs_file_system.a": "", "fsx_openzfs_file_system.b": "" };
  const either =
    "var.first ? aws_fsx_openzfs_file_system.a.root_volume_id : aws_fsx_openzfs_file_system.b.root_volume_id";
  const told = (blocks: Readonly<Record<string, string>>) => {
    const { model, relations } = tell(`variable "first" {\n}\n${resources({ ...FS, ...blocks })}`);
    return { boxes: elementsOf(model).map(({ id }) => id), relations };
  };

  it("use each file system that may be a volume's, and its access point is in its box", () => {
    expect(
      told({
        "fsx_openzfs_volume.data": `parent_volume_id = ${either}`,
        "fsx_s3_access_point_attachment.ap":
          "openzfs_configuration {\n volume_id = aws_fsx_openzfs_volume.data.id\n }",
      }),
    ).toEqual({
      boxes: ["fsxOpenzfsFileSystemA", "fsxOpenzfsFileSystemB", "fsxOpenzfsVolumeData"],
      relations: [
        "fsxOpenzfsVolumeData uses fsxOpenzfsFileSystemA (ref, medium)",
        "fsxOpenzfsVolumeData uses fsxOpenzfsFileSystemB (ref, medium)",
      ],
    });
  });

  it("use the box of each volume that may be an access point's", () => {
    expect(
      told({
        "fsx_openzfs_volume.x": "parent_volume_id = aws_fsx_openzfs_file_system.a.root_volume_id",
        "fsx_openzfs_volume.y": 'parent_volume_id = "fsvol-0"',
        "fsx_s3_access_point_attachment.ap":
          "openzfs_configuration {\n volume_id = var.first ? aws_fsx_openzfs_volume.x.id : aws_fsx_openzfs_volume.y.id\n }",
      }),
    ).toEqual({
      boxes: [
        "fsxOpenzfsFileSystemA",
        "fsxOpenzfsFileSystemB",
        "fsxOpenzfsVolumeY",
        "fsxS3AccessPointAttachmentAp",
      ],
      relations: [
        "fsxS3AccessPointAttachmentAp uses fsxOpenzfsFileSystemA (ref, medium)",
        "fsxS3AccessPointAttachmentAp uses fsxOpenzfsVolumeY (ref, medium)",
      ],
    });
  });

  it("use each file system whose root volume may be a snapshot's", () => {
    expect(told({ "fsx_openzfs_snapshot.daily": `volume_id = ${either}` })).toEqual({
      boxes: ["fsxOpenzfsFileSystemA", "fsxOpenzfsFileSystemB", "fsxOpenzfsSnapshotDaily"],
      relations: [
        "fsxOpenzfsSnapshotDaily uses fsxOpenzfsFileSystemA (ref, medium)",
        "fsxOpenzfsSnapshotDaily uses fsxOpenzfsFileSystemB (ref, medium)",
      ],
    });
  });
});

describe("an S3 access point of an FSx for ONTAP volume", () => {
  const blocks = (volume: string) => ({
    "fsx_ontap_volume.a": "",
    "fsx_ontap_volume.b": "",
    "fsx_s3_access_point_attachment.ap": `ontap_configuration {\n volume_id = ${volume}\n }`,
    "lambda_function.f": "role = aws_iam_role.f.arn",
    "iam_role.f": "",
    "iam_role_policy.f": `role = aws_iam_role.f.id
  policy = jsonencode({ Statement = [{
    Effect   = "Allow"
    Action   = "s3:GetObject"
    Resource = "\${aws_fsx_s3_access_point_attachment.ap.s3_access_point_arn}/object/*"
  }] })`,
  });

  it("has what reads through it read the volume, and uses nothing in its box", () => {
    expect(tell(resources(blocks("aws_fsx_ontap_volume.a.id"))).relations).toEqual([
      "lambdaFunctionF read fsxOntapVolumeA (iam, high)",
    ]);
  });

  it("uses each volume that may be its own from a box of its own", () => {
    const either = "var.first ? aws_fsx_ontap_volume.a.id : aws_fsx_ontap_volume.b.id";
    expect(tell(`variable "first" {\n}\n${resources(blocks(either))}`).relations).toEqual([
      "fsxS3AccessPointAttachmentAp uses fsxOntapVolumeA (ref, medium)",
      "fsxS3AccessPointAttachmentAp uses fsxOntapVolumeB (ref, medium)",
      "lambdaFunctionF read fsxS3AccessPointAttachmentAp (iam, high)",
    ]);
  });
});

describe("keys", () => {
  it("are used by what they encrypt, by any attribute for one, through an alias too", () => {
    const { relations, evidence } = tell(
      resources({
        "kms_key.k": "",
        "kms_alias.k": 'name = "alias/k"\n target_key_id = aws_kms_key.k.id',
        "sns_topic.a": "kms_master_key_id = aws_kms_key.k.id",
        "sqs_queue.b": "kms_master_key_id = aws_kms_alias.k.name",
        "sqs_queue.c": 'kms_master_key_id = "alias/k"',
        "lambda_function.d": "environment {\n variables = { kms_key_arn = aws_kms_key.k.arn }\n }",
      }),
    );
    expect(relations).toEqual([
      "lambdaFunctionD uses kmsKeyK (env, medium)",
      "snsTopicA uses kmsKeyK (ref, high)",
      "sqsQueueB uses kmsKeyK (ref, high)",
      "sqsQueueC uses kmsKeyK (ref, medium)",
    ]);
    expect(evidence[1]).toEqual(["aws_sns_topic.a: kms_master_key_id"]);
  });
});

describe("the credentials of a database cluster", () => {
  const SECRET = `
resource "aws_secretsmanager_secret" "db" {
  name = "prod/db"
}
resource "aws_secretsmanager_secret_version" "db" {
  secret_id     = aws_secretsmanager_secret.db.id
  secret_string = jsonencode({ username = "zQ7user", password = "zQ7password" })
}
`;
  const cluster = (password: string, username = '"zQ7user"') => `
resource "aws_rds_cluster" "c" {
  master_username = ${username}
  master_password = ${password}
}
`;
  const version = (secretId: string) =>
    `data "aws_secretsmanager_secret_version" "db" {\n  secret_id = ${secretId}\n}\n`;
  const DATA = "data.aws_secretsmanager_secret_version.db.secret_string";

  it.each<[string, string, string]>([
    [
      "a version, for both",
      cluster(
        'jsondecode(aws_secretsmanager_secret_version.db.secret_string)["password"]',
        "jsondecode(aws_secretsmanager_secret_version.db.secret_string).username",
      ),
      "high",
    ],
    ["all of a version", cluster("aws_secretsmanager_secret_version.db.secret_string"), "high"],
    [
      "a local",
      `locals {
  db = jsondecode(aws_secretsmanager_secret_version.db.secret_string)
}
${cluster("local.db.password")}`,
      "high",
    ],
    [
      "a data source of the secret",
      version("aws_secretsmanager_secret.db.id") + cluster(`jsondecode(${DATA})["password"]`),
      "high",
    ],
    [
      "a data source of the version",
      version("aws_secretsmanager_secret_version.db.secret_id") + cluster(DATA),
      "high",
    ],
    [
      "a data source of a data source by the name",
      `data "aws_secretsmanager_secret" "db" {\n  name = "prod/db"\n}\n` +
        version("data.aws_secretsmanager_secret.db.id") +
        cluster(DATA),
      "medium",
    ],
    ["a data source by the name", version('"prod/db"') + cluster(DATA), "medium"],
    [
      "a data source by the ARN",
      version('"arn:aws:secretsmanager:eu-west-1:123456789012:secret:prod/db-AbCdEf"') +
        cluster(DATA),
      "medium",
    ],
  ])("are of the secret by %s", (_, blocks, confidence) => {
    const { relations, warnings, unlisted, model } = tell(SECRET + blocks);
    expect(relations).toEqual([`rdsClusterC uses secretsmanagerSecretDb (ref, ${confidence})`]);
    expect([warnings, unlisted]).toEqual([[], []]);
    expect(model).not.toContain("zQ7");
  });

  it.each([
    ["are written", cluster('"zQ7password"')],
    ["are of a secret in no plan", version('"other"') + cluster(DATA)],
    [
      "are of a parameter",
      'resource "aws_ssm_parameter" "p" {}\n' + cluster("aws_ssm_parameter.p.value"),
    ],
  ])("tell nothing when they %s", (_, blocks) => {
    const { relations, warnings, unlisted, model } = tell(SECRET + blocks);
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
    expect(model).not.toContain("zQ7");
  });

  it("are of one of two secrets when the plan alone does not tell which", () => {
    const secret = (name: string) => `
resource "aws_secretsmanager_secret" "${name}" {}
data "aws_secretsmanager_secret_version" "${name}" {
  secret_id = aws_secretsmanager_secret.${name}.id
}
`;
    const text =
      secret("a") +
      secret("b") +
      cluster(
        "(true ? data.aws_secretsmanager_secret_version.a : data.aws_secretsmanager_secret_version.b).secret_string",
      );
    expect(tell(text).relations).toEqual(["rdsClusterC uses secretsmanagerSecretA (ref, high)"]);
    expect(tell({ modules: { "": text }, planOnly: true }).relations).toEqual([
      "rdsClusterC uses secretsmanagerSecretA (ref, medium)",
      "rdsClusterC uses secretsmanagerSecretB (ref, medium)",
    ]);
  });
});

describe("security groups", () => {
  const TWO = {
    "instance.web": "vpc_security_group_ids = [aws_security_group.web.id]",
    "instance.web2": "vpc_security_group_ids = [aws_security_group.web.id]",
    "db_instance.db": "vpc_security_group_ids = [aws_security_group.db.id]",
    "security_group.web": "",
  };
  it.each<[string, Readonly<Record<string, string>>, string]>([
    [
      "ingress in the group",
      { "security_group.db": "ingress {\n security_groups = [aws_security_group.web.id]\n }" },
      "securityGroupWeb connect dbInstanceDb",
    ],
    [
      "an ingress rule",
      {
        "security_group.db": "",
        "vpc_security_group_ingress_rule.r": `security_group_id = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.web.id`,
      },
      "securityGroupWeb connect dbInstanceDb",
    ],
    [
      "an egress rule",
      {
        "security_group.db": "",
        "vpc_security_group_egress_rule.r": `security_group_id = aws_security_group.web.id
  referenced_security_group_id = aws_security_group.db.id`,
      },
      "securityGroupWeb connect dbInstanceDb",
    ],
    [
      "a rule of the older type, in",
      {
        "security_group.db": "",
        "security_group_rule.r": `type = "ingress"
  security_group_id = aws_security_group.db.id
  source_security_group_id = aws_security_group.web.id`,
      },
      "securityGroupWeb connect dbInstanceDb",
    ],
    [
      "a rule of the older type, out",
      {
        "security_group.db": "",
        "security_group_rule.r": `type = "egress"
  security_group_id = aws_security_group.db.id
  source_security_group_id = aws_security_group.web.id`,
      },
      "dbInstanceDb connect securityGroupWeb",
    ],
    [
      "a rule of a group that EKS makes and a data source reads",
      {
        "db_instance.db": "",
        "security_group.db": "",
        "eks_cluster.c": "",
        "security_group_rule.r": `type = "ingress"
  security_group_id = data.aws_security_group.cluster.id
  source_security_group_id = aws_security_group.web.id
}
data "aws_security_group" "cluster" {
  id = aws_eks_cluster.c.vpc_config[0].cluster_security_group_id`,
      },
      "securityGroupWeb connect eksClusterC",
    ],
  ])("%s", (_, blocks, relation) => {
    expect(relationsOf({ ...TWO, ...blocks })).toEqual(
      [
        `${relation} (security-group, medium)`,
        "instanceWeb uses securityGroupWeb (ref, high)",
        "instanceWeb2 uses securityGroupWeb (ref, high)",
      ].sort(),
    );
  });
});

describe("what the plan alone names in an attribute without its key", () => {
  const alone = (text: string, full: readonly string[]) => {
    expect(tell(text).relations).toEqual(full);
    return tell({ modules: { "": text }, planOnly: true });
  };
  const RULE = 'from_port = 5432\n to_port = 5432\n protocol = "tcp"';

  it.each([
    ["ingress", "securityGroupApp connect securityGroupDb"],
    ["egress", "securityGroupDb connect securityGroupApp"],
  ])("%s of a security group connects the groups", (direction, relation) => {
    const text = resources({
      "security_group.app": "",
      "security_group.db": `${direction} {
    ${RULE}
    security_groups = [aws_security_group.app.id]
  }`,
    });
    const relations = [`${relation} (security-group, medium)`];
    const told = alone(text, relations);
    expect(told.relations).toEqual(relations);
    expect(told.evidence).toEqual([[`aws_security_group.db: ${direction}`]]);
    expect(told.warnings).toEqual([]);
    expect(tell(text).evidence).toEqual([[`aws_security_group.db: ${direction}.security_groups`]]);
  });

  it("the function that parses the output of an agent's model is invoked, with less confidence", () => {
    const text = resources({
      "lambda_function.parser": "",
      "lambda_alias.live": "function_name = aws_lambda_function.parser.arn",
      "s3_bucket.prompts": "",
      "bedrockagent_agent.a": `prompt_override_configuration = [{
    override_lambda = aws_lambda_alias.live.arn
    prompt_configurations = [{ base_prompt_template = "See \${aws_s3_bucket.prompts.id}" }]
  }]`,
    });
    const told = alone(text, ["bedrockagentAgentA invoke lambdaFunctionParser (ref, high)"]);
    expect(told.relations).toEqual([
      "bedrockagentAgentA invoke lambdaFunctionParser (ref, medium)",
    ]);
    expect(told.evidence).toEqual([["aws_bedrockagent_agent.a: prompt_override_configuration"]]);
    expect(told.warnings).toEqual([]);
  });

  describe("the function of an agent, which can be written as an ARN that the plan does not list", () => {
    const ARN = "arn:aws:lambda:ap-northeast-1:123456789012:function:parser";
    const WARNING =
      "aws_bedrockagent_agent.a: the plan does not tell what " +
      "prompt_override_configuration.override_lambda names; a relation through it may be missing. " +
      "Pass the directory of the .tf files with --source.";
    const agent = (override: string) =>
      `variable "fn" {}
locals {
  fn = "${ARN}"
}
${resources({
  "lambda_function.parser": 'function_name = "parser"',
  "ssm_parameter.p": "",
  "s3_bucket.prompts": "",
  "bedrockagent_agent.a": `prompt_override_configuration = [{
    override_lambda = ${override}
    prompt_configurations = [{ base_prompt_template = "See \${aws_s3_bucket.prompts.id}" }]
  }]`,
})}`;
    const planned = (override: string, value?: Json) =>
      tell({
        modules: { "": agent(override) },
        planOnly: true,
        variables: { fn: ARN },
        values:
          value === undefined
            ? {}
            : { "aws_bedrockagent_agent.a": { prompt_override_configuration: value } },
      });
    const REST = { prompt_configurations: [{}] };

    it("is a warning, and a relation where the .tf files have the ARN", () => {
      const full = tell(agent(`"${ARN}"`));
      expect(full.relations).toEqual([
        "bedrockagentAgentA invoke lambdaFunctionParser (ref, medium)",
      ]);
      expect(full.warnings).toEqual([]);
      const told = planned(`"${ARN}"`, [{ override_lambda: ARN, ...REST }]);
      expect(told.relations).toEqual([]);
      expect(told.warnings).toEqual([WARNING]);
    });

    it.each<readonly [string, string, Json | undefined]>([
      ["a variable has it", "var.fn", [{ override_lambda: ARN, ...REST }]],
      ["the plan leaves out the key", "aws_ssm_parameter.p.arn", [REST]],
      ["the plan leaves out the attribute", "aws_ssm_parameter.p.arn", undefined],
      // Terraform writes null for an item that is not known yet.
      ["the plan does not have the item yet", "aws_ssm_parameter.p.arn", [null]],
      [
        "one of two items has it",
        `"${ARN}"`,
        [{ override_lambda: null }, { override_lambda: ARN }],
      ],
    ])("is the same warning where %s", (_, override, value) => {
      const told = planned(override, value);
      expect(told.relations).toEqual([]);
      expect(told.warnings).toEqual([WARNING]);
    });

    it.each<readonly [string, string, Json]>([
      ["the key is null", "null", [{ override_lambda: null, ...REST }]],
      ["the attribute is null", "null", null],
      ["the list is empty", "null", []],
    ])("is no warning where %s", (_, override, value) => {
      const told = planned(override, value);
      expect(told.relations).toEqual([]);
      expect(told.warnings).toEqual([]);
    });

    it("is no warning where the plan lists a function, drawn or not", () => {
      const told = planned("aws_lambda_function.parser.arn", [REST]);
      expect(told.relations).toEqual([
        "bedrockagentAgentA invoke lambdaFunctionParser (ref, medium)",
      ]);
      expect(told.warnings).toEqual([]);
      const outside = tell({
        modules: {
          "": `${agent("data.aws_lambda_function.other.arn")}data "aws_lambda_function" "other" {
  function_name = "other"
}
`,
        },
        planOnly: true,
        values: { "aws_bedrockagent_agent.a": { prompt_override_configuration: [REST] } },
      });
      expect(outside.relations).toEqual([]);
      expect(outside.warnings).toEqual([]);
    });

    it("is only the warning of a local where it is one", () => {
      const told = planned("local.fn", [{ override_lambda: ARN, ...REST }]);
      expect(told.relations).toEqual([]);
      expect(told.warnings).toEqual([
        "aws_bedrockagent_agent.a: prompt_override_configuration refers to local.fn, which the plan " +
          "does not describe; relations through it are missing. Pass the directory of the .tf files " +
          "with --source.",
      ]);
    });
  });

  it("a literal id of a group is no warning, since no plan has what it names", () => {
    const text = resources({
      "instance.host": "",
      "security_group.db": `ingress {
    ${RULE}
    description = aws_instance.host.id
    security_groups = ["sg-0123"]
  }`,
    });
    const told = tell({
      modules: { "": text },
      planOnly: true,
      values: { "aws_security_group.db": { ingress: [{ security_groups: ["sg-0123"] }] } },
    });
    expect(told.relations).toEqual([]);
    expect(told.warnings).toEqual([]);
  });

  it("a group is one by its type or by the attribute that has it, and nothing else is", () => {
    const text = `${resources({
      "eks_cluster.c": "",
      "eks_cluster.read": "",
      "db_instance.port": "",
      "instance.security_group_host": "",
      "security_group.db": `ingress {
    from_port = aws_db_instance.port.port
    to_port = aws_db_instance.port.port
    protocol = "tcp"
    cidr_blocks = ["\${aws_instance.security_group_host.private_ip}/32"]
    security_groups = [
      aws_eks_cluster.c.vpc_config[0].cluster_security_group_id,
      data.aws_security_group.read.id,
    ]
  }`,
    })}data "aws_security_group" "read" {
  id = aws_eks_cluster.read.vpc_config[0].cluster_security_group_id
}
`;
    const relations = [
      "eksClusterC connect securityGroupDb (security-group, medium)",
      "eksClusterRead connect securityGroupDb (security-group, medium)",
    ];
    expect(alone(text, relations).relations).toEqual(relations);
  });

  it("a rule that does not say what it can be tells nothing of it", () => {
    const text = resources({
      "secretsmanager_secret.s": "",
      "ecs_task_definition.t": `container_definitions = jsonencode([{
    secrets = [{ name = "S", valueFrom = aws_secretsmanager_secret.s.arn }]
  }])`,
    });
    const told = alone(text, ["ecsTaskDefinitionT read secretsmanagerSecretS (ref, high)"]);
    expect(told.relations).toEqual(["ecsTaskDefinitionT uses secretsmanagerSecretS (ref, medium)"]);
  });

  it("a local is a warning", () => {
    const text = `locals {
  app = aws_security_group.app.id
}
${resources({
  "security_group.app": "",
  "security_group.db": `ingress {\n ${RULE}\n security_groups = [local.app]\n }`,
})}`;
    const told = alone(text, ["securityGroupApp connect securityGroupDb (security-group, medium)"]);
    expect(told.relations).toEqual([]);
    expect(told.warnings).toEqual([
      "aws_security_group.db: ingress refers to local.app, which the plan does not describe; " +
        "relations through it are missing. Pass the directory of the .tf files with --source.",
    ]);
  });

  it("is told by its key where the files of the calling module have the key", () => {
    const modules = {
      "": `${resources({ "security_group.app": "", "security_group.other": "" })}module "db" {
  source = "./db"
  rules = [{
    description = aws_security_group.other.name
    security_groups = [aws_security_group.app.id]
  }]
  groups = { other = aws_security_group.other.id }
}
`,
      db: `variable "rules" {}
variable "groups" {}
${resources({ "security_group.by_rules": "ingress = var.rules", "security_group.by_groups": "ingress {\n security_groups = values(var.groups)\n }" })}`,
    };
    const relations = [
      "securityGroupApp connect dbSecurityGroupByRules (security-group, medium)",
      "securityGroupOther connect dbSecurityGroupByGroups (security-group, medium)",
    ];
    const input = planOf({ modules });
    expect(tell({ modules }).relations).toEqual(relations);
    const { model } = generate([
      { ...input, sources: new Map([...input.sources].filter(([path]) => path === "")) },
    ]);
    expect(arrows(model)).toEqual(relations.map((relation) => relation.replace(/ \(.*/, "")));
  });
});

describe("a setting whose box one of its attributes names", () => {
  it("is as sure of its relation as that attribute is", () => {
    const text = `${resources({
      "servicecatalog_portfolio.p": "",
      "servicecatalog_product.db": "",
      "servicecatalog_product.web": "",
    })}
resource "aws_servicecatalog_product_portfolio_association" "all" {
  for_each     = { db = aws_servicecatalog_product.db.id, web = aws_servicecatalog_product.web.id }
  portfolio_id = aws_servicecatalog_portfolio.p.id
  product_id   = each.value
}
`;
    const plan = {
      modules: { "": text },
      keys: { "aws_servicecatalog_product_portfolio_association.all": ["db", "web"] },
    };
    const relations = (confidence: string) => [
      `servicecatalogProductDb uses servicecatalogPortfolioP (ref, ${confidence})`,
      `servicecatalogProductWeb uses servicecatalogPortfolioP (ref, ${confidence})`,
    ];
    expect(tell(plan).relations).toEqual(relations("high"));
    expect(tell({ ...plan, planOnly: true }).relations).toEqual(relations("medium"));
  });
});

describe("what a rule leaves out", () => {
  it("is a target that is in no plan, counted when the plan names it", () => {
    const { relations, unlisted } = tell(
      resources({
        "sns_topic.a": "",
        "sns_topic_subscription.s": `topic_arn = aws_sns_topic.a.arn
  endpoint = "arn:aws:sqs:eu-west-1:123456789012:elsewhere"`,
      }),
    );
    expect(relations).toEqual([]);
    expect(unlisted).toEqual([
      "aws_sns_topic_subscription.s: endpoint names a resource that is in no plan.",
    ]);
  });

  it("is a relation of a box with itself", () => {
    expect(
      relationsOf({
        "sqs_queue.a": "redrive_policy = jsonencode({ deadLetterTargetArn = aws_sqs_queue.a.arn })",
      }),
    ).toEqual([]);
  });

  it("is a pair that the plan alone does not tell", () => {
    const text = `
locals {
  topics = { a = { topic = aws_sns_topic.a.arn, queue = aws_sqs_queue.a.arn }, b = { topic = aws_sns_topic.b.arn, queue = aws_sqs_queue.b.arn } }
}
resource "aws_sns_topic" "a" {}
resource "aws_sns_topic" "b" {}
resource "aws_sqs_queue" "a" {}
resource "aws_sqs_queue" "b" {}
module "subscribe" {
  source = "./subscribe"
  topics = [aws_sns_topic.a.arn, aws_sns_topic.b.arn]
  queues = [aws_sqs_queue.a.arn, aws_sqs_queue.b.arn]
}
`;
    const module = `
variable "topics" {}
variable "queues" {}
resource "aws_sns_topic_subscription" "all" {
  count     = 2
  topic_arn = var.topics[count.index]
  endpoint  = var.queues[count.index]
}
`;
    const modules = { "": text, subscribe: module };
    expect(tell({ modules }).relations).toEqual([
      "snsTopicA trigger sqsQueueA (event-source, high)",
      "snsTopicB trigger sqsQueueB (event-source, high)",
    ]);
    const { relations, warnings } = tell({ modules, planOnly: true });
    expect(relations).toEqual([]);
    expect(warnings).toEqual([
      "module.subscribe.aws_sns_topic_subscription.all: the plan does not tell which topic_arn goes " +
        "with which endpoint; no relation inferred. Pass the directory of the .tf files with --source.",
    ]);
  });
});

describe("the credentials of a database instance", () => {
  const secret = (secretString: string) =>
    resources({
      "secretsmanager_secret.db": 'name = "db"',
      "secretsmanager_secret_version.db": `secret_id = aws_secretsmanager_secret.db.id
  secret_string = ${secretString}`,
    });
  const SECRET = secret('jsonencode({ username = "USER-VALUE", password = var.password })');
  const VARIABLE = 'variable "password" {\n  default = "PASSWORD-VALUE"\n}\n';
  const FROM_VERSION = 'jsondecode(aws_secretsmanager_secret_version.db.secret_string)["password"]';

  it.each<[string, string, string]>([
    ["the password", `username = "USER-VALUE"\n  password = ${FROM_VERSION}`, "password"],
    [
      "the username",
      `username = jsondecode(aws_secretsmanager_secret_version.db.secret_string).username
  password = var.password`,
      "username",
    ],
    [
      "both",
      `username = jsondecode(aws_secretsmanager_secret_version.db.secret_string).username
  password = ${FROM_VERSION}`,
      "username, password",
    ],
    [
      "a secret that is only the password",
      'username = "USER-VALUE"\n  password = aws_secretsmanager_secret_version.db.secret_string',
      "password",
    ],
    [
      "a local",
      'username = "USER-VALUE"\n  password = local.credentials["password"]\n}\n' +
        "locals {\n  credentials = jsondecode(aws_secretsmanager_secret_version.db.secret_string)",
      "password",
    ],
  ])("use the secret that they are read from, by %s", (_, body, attributes) => {
    const told = tell(VARIABLE + SECRET + resources({ "db_instance.main": body }));
    expect(told.relations).toEqual(["dbInstanceMain uses secretsmanagerSecretDb (ref, high)"]);
    expect(told.evidence).toEqual([[`aws_db_instance.main: ${attributes}`]]);
    expect([...told.warnings, ...told.unlisted]).toEqual([]);
    expect(told.model).not.toMatch(/USER-VALUE|PASSWORD-VALUE/);
  });

  const data = (secretId: string) =>
    `data "aws_secretsmanager_secret_version" "db" {\n  secret_id = ${secretId}\n}\n` +
    resources({
      "db_instance.main":
        'password = jsondecode(data.aws_secretsmanager_secret_version.db.secret_string)["password"]',
    });

  it.each<[string, string, readonly string[]]>([
    [
      "a reference",
      "aws_secretsmanager_secret.db.id",
      ["dbInstanceMain uses secretsmanagerSecretDb (ref, high)"],
    ],
    ["its name", '"db"', ["dbInstanceMain uses secretsmanagerSecretDb (ref, medium)"]],
    ["the name of one in no plan", '"other"', []],
  ])("use the secret of a data source by %s", (_, secretId, relations) => {
    const told = tell(VARIABLE + SECRET + data(secretId));
    expect(told.relations).toEqual(relations);
    expect([...told.warnings, ...told.unlisted]).toEqual([]);
    expect(told.model).not.toMatch(/USER-VALUE|PASSWORD-VALUE/);
  });

  it("use the secret by the plan alone", () => {
    const text =
      VARIABLE + SECRET + resources({ "db_instance.main": `password = ${FROM_VERSION}` });
    expect(tell({ modules: { "": text }, planOnly: true }).relations).toEqual([
      "dbInstanceMain uses secretsmanagerSecretDb (ref, high)",
    ]);
  });

  it.each<[string, string]>([
    ["written in the configuration", 'username = "USER-VALUE"\n  password = "PASSWORD-VALUE"'],
    // Its text is the name of the secret, which is no reference to it.
    ["the name of a secret", 'username = "db"\n  password = "db"'],
    ["of a variable, which the secret has too", "password = var.password"],
    ["of a parameter", "password = aws_ssm_parameter.p.value"],
  ])("use no secret when they are %s", (_, body) => {
    const told = tell(
      VARIABLE + SECRET + resources({ "ssm_parameter.p": "", "db_instance.main": body }),
    );
    expect(told.relations).toEqual([]);
    expect([...told.warnings, ...told.unlisted]).toEqual([]);
    expect(told.model).not.toMatch(/USER-VALUE|PASSWORD-VALUE/);
  });
});

describe.each([
  ["aws_rds_cluster", "master_password_wo", "rdsClusterMain"],
  ["aws_db_instance", "password_wo", "dbInstanceMain"],
])("the write-only password of an %s", (type, attribute, id) => {
  /** Relates a plan that, as the real one, has no value for what is write-only. */
  const related = (password: string, planOnly: boolean, blocks = "") =>
    tell({
      modules: {
        "":
          resources({
            "secretsmanager_secret.db": 'name = "db"',
            "secretsmanager_secret_version.db": `secret_id = aws_secretsmanager_secret.db.id
  secret_string = "PASSWORD-VALUE"`,
          }) +
          blocks +
          `resource "${type}" "main" {\n  ${attribute} = ${password}\n  ${attribute}_version = 1\n}\n`,
      },
      values: { [`${type}.main`]: { [attribute]: null } },
      planOnly,
    });
  const data = (secretId: string) =>
    `data "aws_secretsmanager_secret_version" "read" {\n  secret_id = ${secretId}\n}\n`;
  const READ = "data.aws_secretsmanager_secret_version.read.secret_string";

  it.each<[string, string, string, string]>([
    ["a version", "aws_secretsmanager_secret_version.db.secret_string", "", "high"],
    [
      "a key of a version",
      'jsondecode(aws_secretsmanager_secret_version.db.secret_string)["password"]',
      "",
      "high",
    ],
    ["a data source by a reference", READ, data("aws_secretsmanager_secret.db.id"), "high"],
    ["a data source by the name", READ, data('"db"'), "medium"],
  ])("uses the secret by %s", (_, password, blocks, confidence) => {
    for (const planOnly of [false, true]) {
      const told = related(password, planOnly, blocks);
      expect(told.relations).toEqual([`${id} uses secretsmanagerSecretDb (ref, ${confidence})`]);
      expect(told.evidence).toEqual([[`${type}.main: ${attribute}`]]);
      expect([...told.warnings, ...told.unlisted]).toEqual([]);
      expect(told.model).not.toContain("PASSWORD-VALUE");
    }
  });

  it("uses no secret when it is written in the configuration", () => {
    for (const planOnly of [false, true]) {
      const told = related('"PASSWORD-VALUE"', planOnly);
      expect([...told.relations, ...told.warnings, ...told.unlisted]).toEqual([]);
      expect(told.model).not.toContain("PASSWORD-VALUE");
    }
  });
});
