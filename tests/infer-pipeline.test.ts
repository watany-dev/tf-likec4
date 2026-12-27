import { describe, expect, it } from "vite-plus/test";
import { resources, tell } from "./relate.js";

const action = (category: string, provider: string, configuration: string) => `
  stage {
    name = "${category}"
    action {
      name = "a"
      category = "${category}"
      provider = "${provider}"
      configuration = { ${configuration} }
    }
  }`;

const relationsOf = (target: string, stage: string, more: Readonly<Record<string, string>> = {}) =>
  tell(resources({ [target]: 'name = "t"', "codepipeline.p": stage, ...more })).relations;

describe("the actions of a pipeline", () => {
  it.each([
    ["codebuild_project", "Build", "CodeBuild", "ProjectName", "codebuildProject", "uses"],
    ["codebuild_project", "Test", "CodeBuild", "ProjectName", "codebuildProject", "uses"],
    ["codedeploy_app", "Deploy", "CodeDeploy", "ApplicationName", "codedeployApp", "deploy"],
    ["codedeploy_app", "Deploy", "CodeDeployToECS", "ApplicationName", "codedeployApp", "deploy"],
    ["ecs_service", "Deploy", "ECS", "ServiceName", "ecsService", "deploy"],
    ["s3_bucket", "Deploy", "S3", "BucketName", "s3Bucket", "deploy"],
    ["lambda_function", "Invoke", "Lambda", "FunctionName", "lambdaFunction", "invoke"],
    [
      "sfn_state_machine",
      "Invoke",
      "StepFunctions",
      "StateMachineArn",
      "sfnStateMachine",
      "invoke",
    ],
    ["sns_topic", "Approval", "Manual", "NotificationArn", "snsTopic", "publish"],
  ])("%s: %s by %s", (type, category, provider, key, id, kind) => {
    expect(
      relationsOf(`${type}.t`, action(category, provider, `${key} = aws_${type}.t.name`)),
    ).toEqual([`codepipelineP ${kind} ${id}T (pipeline, high)`]);
  });

  it.each([
    ["codecommit_repository", "CodeCommit", "RepositoryName", "codecommitRepositoryT"],
    ["ecr_repository", "ECR", "RepositoryName", "ecrRepositoryT"],
    ["s3_bucket", "S3", "S3Bucket", "s3BucketT"],
  ])("%s starts it", (type, provider, key, id) => {
    expect(
      relationsOf(`${type}.t`, action("Source", provider, `${key} = aws_${type}.t.name`)),
    ).toEqual([`${id} trigger codepipelineP (pipeline, high)`]);
  });

  it("name a CodeDeploy application by its name alone", () => {
    expect(
      relationsOf("codedeploy_app.a", action("Deploy", "CodeDeploy", 'ApplicationName = "t"')),
    ).toEqual(["codepipelineP deploy codedeployAppA (pipeline, medium)"]);
  });

  it("are left out when they are of another kind, or name what no plan has", () => {
    expect(
      relationsOf("s3_bucket.t", action("Deploy", "ServiceCatalog", "X = aws_s3_bucket.t.id")),
    ).toEqual([]);
    expect(relationsOf("s3_bucket.t", action("Deploy", "S3", 'BucketName = "gone"'))).toEqual([]);
    expect(relationsOf("s3_bucket.t", action("Deploy", "S3", 'Other = "x"'))).toEqual([]);
    expect(relationsOf("s3_bucket.t", 'name = "p"')).toEqual([]);
  });

  it("name one of several projects as a guess, and the store of their artifacts", () => {
    expect(
      relationsOf(
        "codebuild_project.t",
        `artifact_store {
    location = aws_s3_bucket.a.bucket
  }${action("Build", "CodeBuild", 'ProjectName = "t"').replace('"t"', "data.aws_x.y.z ? aws_codebuild_project.t.name : aws_codebuild_project.u.name")}`,
        { "codebuild_project.u": 'name = "u"', "s3_bucket.a": "" },
      ),
    ).toEqual([
      "codepipelineP uses codebuildProjectT (pipeline, medium)",
      "codepipelineP uses codebuildProjectU (pipeline, medium)",
      "codepipelineP readwrite s3BucketA (ref, high)",
    ]);
  });
});
