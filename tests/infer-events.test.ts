import { describe, expect, it } from "vite-plus/test";
import { resources, tell } from "./relate.js";

const TARGET = {
  "lambda_function.f": "",
  "cloudwatch_event_target.t": `rule = aws_cloudwatch_event_rule.r.name
  arn = aws_lambda_function.f.arn`,
};
const rule = (pattern: string, more = "") => ({
  "cloudwatch_event_rule.r": `event_pattern = jsonencode(${pattern})\n${more}`,
});
const into = (blocks: Readonly<Record<string, string>>, text = "") =>
  tell(resources({ ...TARGET, ...blocks }) + text).relations.filter(
    (each) => !each.startsWith("cloudwatchEventRuleR trigger lambdaFunctionF"),
  );

describe("event patterns", () => {
  it("draws what a pattern names", () => {
    const pattern =
      '{ source = ["aws.s3"], detail = { bucket = { name = [aws_s3_bucket.b.id] } } }';
    expect(into({ "s3_bucket.b": "", ...rule(pattern) })).toEqual([
      "s3BucketB trigger cloudwatchEventRuleR (event-source, medium)",
    ]);
  });

  it("draws nothing for API calls, which CloudTrail tells of", () => {
    const pattern =
      '{ detail-type = ["AWS API Call via CloudTrail"], detail = { name = [aws_s3_bucket.b.id] } }';
    expect(into({ "s3_bucket.b": "", ...rule(pattern) })).toEqual([]);
  });

  const DETECTOR = { "guardduty_detector.d": "", "securityhub_account.h": "" };
  it("draws the one detector of a rule on the default bus", () => {
    const found = "guarddutyDetectorD trigger cloudwatchEventRuleR (event-source, medium)";
    const pattern = '{ source = ["aws.guardduty", "aws.ec2"] }';
    expect(into({ ...DETECTOR, ...rule(pattern) })).toEqual([found]);
    expect(into({ ...DETECTOR, ...rule(pattern, 'event_bus_name = "default"') })).toEqual([found]);
    expect(into({ ...rule('{ source = ["aws.securityhub"] }'), ...DETECTOR })).toEqual([
      "securityhubAccountH trigger cloudwatchEventRuleR (event-source, medium)",
    ]);
  });

  it("draws none of several, on another bus, or in another region", () => {
    const pattern = '{ source = ["aws.guardduty"] }';
    expect(into({ ...DETECTOR, "guardduty_detector.e": "", ...rule(pattern) })).toEqual([]);
    expect(into({ ...DETECTOR, ...rule(pattern, 'event_bus_name = "other"') })).toEqual([]);
    expect(
      into({
        ...DETECTOR,
        "cloudwatch_event_bus.b": 'name = "b"',
        ...rule(pattern, "event_bus_name = aws_cloudwatch_event_bus.b.name"),
      }),
    ).toEqual(["cloudwatchEventBusB trigger cloudwatchEventRuleR (event-source, high)"]);
    expect(
      into(
        { "guardduty_detector.d": "provider = aws.us", ...rule(pattern) },
        'provider "aws" {\n region = "eu-west-1"\n}\nprovider "aws" {\n alias = "us"\n region = "us-east-1"\n}\n',
      ),
    ).toEqual([]);
  });
});
