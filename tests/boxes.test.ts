import { describe, expect, it } from "vite-plus/test";
import { elementsOf, planOf } from "./plans.js";
import { resources, tell } from "./relate.js";
import { generate } from "./output-contract.js";

/** `<id>: <types>` of each box, a type without its provider. */
const boxesOf = (blocks: Readonly<Record<string, string>>): readonly string[] =>
  elementsOf(generate([planOf(resources(blocks))]).model).map(
    ({ id, types }) => `${id}: ${types.map((each) => each.replace("aws_", "")).join(", ")}`,
  );

describe("settings are in the box of what they belong to", () => {
  it.each<[string, Readonly<Record<string, string>>, readonly string[]]>([
    [
      "through another setting",
      {
        "lb.a": "",
        "lb_listener.l": "load_balancer_arn = aws_lb.a.arn",
        "lb_listener_rule.r": "listener_arn = aws_lb_listener.l.arn",
      },
      ["lbA: lb, lb_listener, lb_listener_rule"],
    ],
    [
      "by the first attribute that names one",
      {
        "db_snapshot.s": "db_instance_identifier = aws_db_instance.d.identifier",
        "db_instance.d": "",
        "db_snapshot_copy.c": "source_db_snapshot_identifier = aws_db_snapshot.s.db_snapshot_arn",
      },
      ["dbInstanceD: db_instance, db_snapshot, db_snapshot_copy"],
    ],
    [
      "or by the next one when the first names none in the plans",
      {
        "servicecatalog_portfolio.p": "",
        "servicecatalog_product.web": "",
        "servicecatalog_product_portfolio_association.elsewhere": `portfolio_id = aws_servicecatalog_portfolio.p.id
  product_id = "prod-elsewhere"`,
        "servicecatalog_product_portfolio_association.web": `portfolio_id = aws_servicecatalog_portfolio.p.id
  product_id = aws_servicecatalog_product.web.id`,
      },
      [
        "servicecatalogPortfolioP: servicecatalog_portfolio, servicecatalog_product_portfolio_association",
        "servicecatalogProductWeb: servicecatalog_product, servicecatalog_product_portfolio_association",
      ],
    ],
    [
      "only when it is of a type that they can belong to",
      {
        "ecs_cluster.c": 'name = "c"',
        "ecs_service.s": 'name = "s"',
        "appautoscaling_target.t":
          'resource_id = "service/${aws_ecs_cluster.c.name}/${aws_ecs_service.s.name}"',
        "appautoscaling_policy.p": "resource_id = aws_appautoscaling_target.t.resource_id",
      },
      [
        "ecsClusterC: ecs_cluster",
        "ecsServiceS: appautoscaling_policy, appautoscaling_target, ecs_service",
      ],
    ],
    [
      "which can be a type that is named like its settings",
      {
        "ses_domain_identity.d": 'domain = "example.com"',
        "ses_domain_dkim.k": "domain = aws_ses_domain_identity.d.domain",
        "ses_domain_mail_from.m": "domain = aws_ses_domain_identity.d.domain",
        "ses_domain_identity_verification.v": "domain = aws_ses_domain_identity.d.id",
        "ses_identity_policy.p": "identity = aws_ses_domain_identity.d.arn",
        "ses_email_identity.e": "",
        "ses_identity_notification_topic.n": "identity = aws_ses_email_identity.e.arn",
      },
      [
        "sesDomainIdentityD: ses_domain_dkim, ses_domain_identity, ses_domain_identity_verification, ses_domain_mail_from, ses_identity_policy",
        "sesEmailIdentityE: ses_email_identity, ses_identity_notification_topic",
      ],
    ],
    [
      "by its name alone",
      {
        "codedeploy_app.a": 'name = "a"',
        "codedeploy_app.b": 'name = "b"',
        "codedeploy_deployment_group.g": 'app_name = "b"',
      },
      [
        "codedeployAppA: codedeploy_app",
        "codedeployAppB: codedeploy_app, codedeploy_deployment_group",
      ],
    ],
    [
      "and nowhere when it is in no plan, or itself",
      {
        "s3_bucket.b": "",
        "s3_bucket_policy.p": 'bucket = "elsewhere"',
        "route_table.t": "vpc_id = aws_route_table.t.vpc_id",
      },
      ["s3BucketB: s3_bucket"],
    ],
  ])("%s", (_, blocks, boxes) => {
    expect(boxesOf(blocks)).toEqual(boxes);
  });

  it("counts those of nothing in the plans", () => {
    const { warnings, unlisted } = tell(
      resources({ "s3_bucket_policy.p": 'bucket = "elsewhere"', "sqs_queue.q": "" }),
    );
    expect(warnings).toEqual([
      "Settings of resources that no plan has are not drawn and not listed (1). Run with --verbose to list them.",
    ]);
    expect(unlisted).toEqual(["aws_s3_bucket_policy.p: what it belongs to is in no plan."]);
  });
});

describe("shared settings", () => {
  const GROUP = { "security_group.g": "" };
  const uses = "vpc_security_group_ids = [aws_security_group.g.id]";
  it("are in the box of their only user, through others that share", () => {
    expect(boxesOf({ ...GROUP, "instance.a": uses })).toEqual([
      "instanceA: instance, security_group",
    ]);
    expect(
      boxesOf({
        "wafv2_ip_set.s": "",
        "wafv2_rule_group.g":
          "rule {\n statement {\n ip_set_reference_statement {\n arn = aws_wafv2_ip_set.s.arn\n }\n }\n }",
        "wafv2_web_acl.w":
          "rule {\n statement {\n rule_group_reference_statement {\n arn = aws_wafv2_rule_group.g.arn\n }\n }\n }",
      }),
    ).toEqual(["wafv2WebAclW: wafv2_ip_set, wafv2_rule_group, wafv2_web_acl"]);
  });

  it("are a box that each of several users uses, or that none does", () => {
    expect(boxesOf({ ...GROUP, "instance.a": uses, "instance.b": uses })).toEqual([
      "instanceA: instance",
      "instanceB: instance",
      "securityGroupG: security_group",
    ]);
    expect(boxesOf(GROUP)).toEqual(["securityGroupG: security_group"]);
  });

  it("stay a box beside a user that cannot have them", () => {
    expect(
      boxesOf({
        "ecs_task_definition.t": "",
        "scheduler_schedule.s":
          "target {\n ecs_parameters {\n task_definition_arn = aws_ecs_task_definition.t.arn\n }\n }",
      }),
    ).toEqual([
      "ecsTaskDefinitionT: ecs_task_definition",
      "schedulerScheduleS: scheduler_schedule",
    ]);
  });

  it("stay a box when deployments swap them", () => {
    const listener = (group: string) =>
      `load_balancer_arn = aws_lb.a.arn\n default_action {\n target_group_arn = aws_lb_target_group.${group}.arn\n }`;
    expect(
      boxesOf({
        "lb.a": "",
        "lb_listener.l": listener("blue"),
        "lb_target_group.blue": "",
        "lb_target_group.green": "",
        "lb_target_group.other": "",
        "lb_listener.m": listener("other"),
        "ecs_service.s": `load_balancer {
    target_group_arn = aws_lb_target_group.blue.arn
    advanced_configuration {
      alternate_target_group_arn = aws_lb_target_group.green.arn
    }
  }`,
      }),
    ).toEqual([
      "ecsServiceS: ecs_service",
      "lbA: lb, lb_listener, lb_target_group",
      "lbTargetGroupBlue: lb_target_group",
      "lbTargetGroupGreen: lb_target_group",
    ]);
  });
});
