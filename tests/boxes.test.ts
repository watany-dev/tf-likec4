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
    ...["lb", "alb"].map((lb): [string, Readonly<Record<string, string>>, readonly string[]] => [
      `with what only its listener uses, by the type aws_${lb}`,
      {
        [`${lb}.a`]: "",
        [`${lb}_listener.l`]: `load_balancer_arn = aws_${lb}.a.arn
  default_action {
    target_group_arn = aws_${lb}_target_group.g.arn
  }
  mutual_authentication {
    trust_store_arn = aws_lb_trust_store.t.arn
  }`,
        [`${lb}_target_group.g`]: "",
        "lb_trust_store.t": "",
      },
      [`${lb}A: ${[lb, `${lb}_listener`, `${lb}_target_group`, "lb_trust_store"].join(", ")}`],
    ]),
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

describe("parts of an FSx file system", () => {
  const FS = { "fsx_ontap_file_system.a": "", "fsx_ontap_file_system.b": "" };
  const SVM = "fsx_ontap_storage_virtual_machine";
  const apart = [
    "fsxOntapFileSystemA: fsx_ontap_file_system",
    "fsxOntapFileSystemB: fsx_ontap_file_system",
    `fsxOntapStorageVirtualMachineS: ${SVM}`,
  ];

  it("are in its box", () => {
    expect(
      boxesOf({ ...FS, [`${SVM}.s`]: "file_system_id = aws_fsx_ontap_file_system.a.id" }),
    ).toEqual([`fsxOntapFileSystemA: fsx_ontap_file_system, ${SVM}`, apart[1]]);
  });

  it("are in the box of each when the instances of one block have one each, and beside a box for one that has none", () => {
    const svms = (ids: Readonly<Record<string, string>>) => {
      const entries = Object.entries(ids).map(([key, id]) => `${key} = ${id}`);
      const { model } = generate([
        planOf({
          modules: {
            "": resources({
              ...FS,
              [`${SVM}.s`]: `for_each = { ${entries.join(", ")} }\n file_system_id = each.value`,
            }),
          },
          keys: { [`aws_${SVM}.s`]: Object.keys(ids) },
        }),
      ]);
      return elementsOf(model).map(({ id, types }) => `${id}: ${types.join(", ")}`);
    };
    const each = {
      a: "aws_fsx_ontap_file_system.a.id",
      b: "aws_fsx_ontap_file_system.b.id",
    };
    const both = ["A", "B"].map(
      (name) => `fsxOntapFileSystem${name}: aws_fsx_ontap_file_system, aws_${SVM}`,
    );
    expect(svms(each)).toEqual(both);
    expect(svms({ ...each, c: '"fs-0123456789abcdef0"' })).toEqual([
      ...both,
      `fsxOntapStorageVirtualMachineS: aws_${SVM}`,
    ]);
  });

  it("are a box of their own when it is in no plan, and nothing is left out", () => {
    const blocks = { ...FS, [`${SVM}.s`]: 'file_system_id = "fs-0123456789abcdef0"' };
    expect(boxesOf(blocks)).toEqual(apart);
    const { relations, warnings, unlisted } = tell(resources(blocks));
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
  });

  it("are not in the box of what only holds its id", () => {
    const { model, relations } = tell(
      resources({
        "ssm_parameter.id": 'name = "fs"',
        [`${SVM}.s`]: "file_system_id = aws_ssm_parameter.id.value",
      }),
    );
    expect(elementsOf(model).map(({ id }) => id)).toEqual([
      "fsxOntapStorageVirtualMachineS",
      "ssmParameterId",
    ]);
    expect(relations).toEqual(["fsxOntapStorageVirtualMachineS uses ssmParameterId (ref, high)"]);
  });

  const VOLUME = "fsx_ontap_volume";
  const volume = {
    [`${VOLUME}.v`]: `storage_virtual_machine_id = aws_${SVM}.s.id`,
  };

  it("are in its box through each other", () => {
    expect(
      boxesOf({
        ...FS,
        [`${SVM}.s`]: "file_system_id = aws_fsx_ontap_file_system.a.id",
        ...volume,
      }),
    ).toEqual([`fsxOntapFileSystemA: fsx_ontap_file_system, ${SVM}, ${VOLUME}`, apart[1]]);
  });

  it("are in the box of the part that stands alone, when the file system is in no plan", () => {
    const blocks = { ...FS, [`${SVM}.s`]: 'file_system_id = "fs-0123456789abcdef0"', ...volume };
    expect(boxesOf(blocks)).toEqual([...apart.slice(0, 2), `${apart[2]}, ${VOLUME}`]);
    const { relations, warnings, unlisted } = tell(resources(blocks));
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
  });

  it("are a box of their own when the part that they belong to is in no plan", () => {
    const blocks = {
      ...FS,
      [`${VOLUME}.v`]: 'storage_virtual_machine_id = "svm-0123456789abcdef0"',
    };
    expect(boxesOf(blocks)).toEqual([...apart.slice(0, 2), `fsxOntapVolumeV: ${VOLUME}`]);
    const { relations, warnings, unlisted } = tell(resources(blocks));
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
  });
});

describe("volumes of an FSx for OpenZFS file system and their access points", () => {
  const VOLUME = "fsx_openzfs_volume";
  const POINT = "fsx_s3_access_point_attachment";
  const under = (id: string) => `parent_volume_id = ${id}`;
  const on = (id: string) => `openzfs_configuration {\n volume_id = ${id}\n }`;
  const NESTED = {
    "fsx_openzfs_file_system.fs": "",
    [`${VOLUME}.home`]: under("aws_fsx_openzfs_file_system.fs.root_volume_id"),
    [`${VOLUME}.users`]: under(`aws_${VOLUME}.home.id`),
    [`${VOLUME}.alice`]: under(`aws_${VOLUME}.users.id`),
    [`${POINT}.alice`]: on(`aws_${VOLUME}.alice.id`),
  };

  it("are in its box at every depth under the root volume", () => {
    expect(boxesOf(NESTED)).toEqual([
      `fsxOpenzfsFileSystemFs: fsx_openzfs_file_system, ${VOLUME}, ${POINT}`,
    ]);
    expect(tell(resources(NESTED)).relations).toEqual([]);
  });

  it("are in its box when the access point is on the root volume", () => {
    expect(
      boxesOf({
        "fsx_openzfs_file_system.fs": "",
        [`${POINT}.root`]: on("aws_fsx_openzfs_file_system.fs.root_volume_id"),
      }),
    ).toEqual([`fsxOpenzfsFileSystemFs: fsx_openzfs_file_system, ${POINT}`]);
  });

  it("are in the box of the first volume whose parent is in no plan", () => {
    const blocks = { ...NESTED, [`${VOLUME}.home`]: under('"fsvol-0123456789abcdef0"') };
    expect(boxesOf(blocks)).toEqual([
      "fsxOpenzfsFileSystemFs: fsx_openzfs_file_system",
      `fsxOpenzfsVolumeHome: ${VOLUME}, ${POINT}`,
    ]);
    const { relations, warnings, unlisted } = tell(resources(blocks));
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
  });

  it("have an access point in the box of a volume without a parent, as in issue 76", () => {
    expect(
      boxesOf({ [`${VOLUME}.data`]: "", [`${POINT}.ap`]: on(`aws_${VOLUME}.data.id`) }),
    ).toEqual([`fsxOpenzfsVolumeData: ${VOLUME}, ${POINT}`]);
  });
});

describe("snapshots of FSx for OpenZFS volumes", () => {
  const VOLUME = "fsx_openzfs_volume";
  const SNAPSHOT = "fsx_openzfs_snapshot";
  const FS = "fsx_openzfs_file_system";

  it("are in the box of the file system, of its root volume and of one under it, as in issue 97", () => {
    const blocks = {
      [`${FS}.fs`]: "",
      [`${VOLUME}.home`]: `parent_volume_id = aws_${FS}.fs.root_volume_id`,
      [`${SNAPSHOT}.root`]: `volume_id = aws_${FS}.fs.root_volume_id`,
      [`${SNAPSHOT}.home`]: `volume_id = aws_${VOLUME}.home.id`,
    };
    expect(boxesOf(blocks)).toEqual([`fsxOpenzfsFileSystemFs: ${FS}, ${SNAPSHOT}, ${VOLUME}`]);
    const { relations, warnings, unlisted } = tell(resources(blocks));
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
  });

  it("are in the box of a volume whose parent is in no plan", () => {
    expect(
      boxesOf({
        [`${VOLUME}.home`]: 'parent_volume_id = "fsvol-0123456789abcdef0"',
        [`${SNAPSHOT}.home`]: `volume_id = aws_${VOLUME}.home.id`,
      }),
    ).toEqual([`fsxOpenzfsVolumeHome: ${SNAPSHOT}, ${VOLUME}`]);
  });

  it("are a box of their own when the volume is in no plan, and nothing is left out", () => {
    const blocks = {
      [`${FS}.fs`]: "",
      [`${SNAPSHOT}.home`]: 'volume_id = "fsvol-0123456789abcdef0"',
    };
    expect(boxesOf(blocks)).toEqual([
      `fsxOpenzfsFileSystemFs: ${FS}`,
      `fsxOpenzfsSnapshotHome: ${SNAPSHOT}`,
    ]);
    const { relations, warnings, unlisted } = tell(resources(blocks));
    expect([relations, warnings, unlisted]).toEqual([[], [], []]);
  });
});

describe("an S3 access point of an FSx for ONTAP volume", () => {
  const accessPoint = (volume: string) => `ontap_configuration {\n volume_id = ${volume}\n }`;
  const AP = "fsx_s3_access_point_attachment.ap";

  it("is in the box of the volume", () => {
    expect(
      boxesOf({
        "fsx_ontap_volume.data": "",
        [AP]: accessPoint("aws_fsx_ontap_volume.data.id"),
      }),
    ).toEqual(["fsxOntapVolumeData: fsx_ontap_volume, fsx_s3_access_point_attachment"]);
  });

  it("is in the box of the volume that it takes from for_each", () => {
    expect(
      boxesOf({
        "fsx_ontap_volume.data": 'for_each = toset(["a", "b"])',
        [AP]: `for_each = aws_fsx_ontap_volume.data\n${accessPoint("each.value.id")}`,
      }),
    ).toEqual(["fsxOntapVolumeData: fsx_ontap_volume, fsx_s3_access_point_attachment"]);
  });

  it("is a box of its own when the volume is in no plan", () => {
    const { model, warnings, unlisted } = tell(
      resources({
        "fsx_ontap_volume.data": "",
        [AP]: accessPoint('"fsvol-0123456789abcdef0"'),
      }),
    );
    expect(elementsOf(model).map(({ id }) => id)).toEqual([
      "fsxOntapVolumeData",
      "fsxS3AccessPointAttachmentAp",
    ]);
    expect([warnings, unlisted]).toEqual([[], []]);
  });

  it("is a box that uses each volume that it can be of", () => {
    const { model, relations } = tell(
      `variable "first" {\n}\n${resources({
        "fsx_ontap_volume.a": "",
        "fsx_ontap_volume.b": "",
        [AP]: accessPoint("var.first ? aws_fsx_ontap_volume.a.id : aws_fsx_ontap_volume.b.id"),
      })}`,
    );
    expect(elementsOf(model)).toHaveLength(3);
    expect(relations).toEqual([
      "fsxS3AccessPointAttachmentAp uses fsxOntapVolumeA (ref, medium)",
      "fsxS3AccessPointAttachmentAp uses fsxOntapVolumeB (ref, medium)",
    ]);
  });
});

describe("a data repository association of an FSx for Lustre file system", () => {
  const FS = { "fsx_lustre_file_system.a": "", "fsx_lustre_file_system.b": "" };
  const ASSOCIATION = "fsx_data_repository_association";
  const told = (id: string) => {
    const { model, relations, warnings, unlisted } = tell(
      `variable "first" {\n}\n${resources({
        ...FS,
        "s3_bucket.data": "",
        [`${ASSOCIATION}.data`]: `file_system_id = ${id}
  data_repository_path = "s3://\${aws_s3_bucket.data.id}"
  file_system_path = "/data"`,
      })}`,
    );
    const boxes = elementsOf(model).map(({ id: box, types }) => `${box}: ${types.join(", ")}`);
    return { boxes, relations, warnings, unlisted };
  };
  const alone = [
    `fsxDataRepositoryAssociationData: aws_${ASSOCIATION}`,
    "fsxLustreFileSystemA: aws_fsx_lustre_file_system",
    "fsxLustreFileSystemB: aws_fsx_lustre_file_system",
    "s3BucketData: aws_s3_bucket",
  ];

  it("is in the box of the file system, as in issue 98", () => {
    expect(told("aws_fsx_lustre_file_system.a.id")).toEqual({
      boxes: [
        `fsxLustreFileSystemA: aws_${ASSOCIATION}, aws_fsx_lustre_file_system`,
        ...alone.slice(2),
      ],
      relations: [],
      warnings: [],
      unlisted: [],
    });
  });

  it("is a box of its own when the file system is in no plan", () => {
    expect(told('"fs-0123456789abcdef0"')).toEqual({
      boxes: alone,
      relations: [],
      warnings: [],
      unlisted: [],
    });
  });

  it("is a box that uses each file system that it can be of", () => {
    expect(
      told("var.first ? aws_fsx_lustre_file_system.a.id : aws_fsx_lustre_file_system.b.id"),
    ).toEqual({
      boxes: alone,
      relations: [
        "fsxDataRepositoryAssociationData uses fsxLustreFileSystemA (ref, medium)",
        "fsxDataRepositoryAssociationData uses fsxLustreFileSystemB (ref, medium)",
      ],
      warnings: [],
      unlisted: [],
    });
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
