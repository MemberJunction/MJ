import { Command, Flags } from '@oclif/core';
import {
  LoadEstateCertReceiptFile,
  LoadPublishTargetsFile,
  LoadReleaseManifestFile,
  VerifyPublishAgainstCertification,
} from '../../../lib/estate-certify/index.js';

export default class TestEstateCertifyVerifyPublish extends Command {
  static description =
    'Verify publish targets against an untampered, passed estate certification receipt and immutable release-manifest.json';

  static examples = [
    '<%= config.bin %> <%= command.id %> --manifest=./release-manifest.json --receipt=./release-cert-receipt.json --targets=./publish-targets.json',
  ];

  static flags = {
    manifest: Flags.string({
      description: 'Path to immutable release-manifest.json',
      required: true,
    }),
    receipt: Flags.string({
      description: 'Path to SHA-bound release-cert-receipt.json',
      required: true,
    }),
    targets: Flags.string({
      description: 'Path to JSON array (or { Targets: [...] }) of { AppSlug, GitSha, Version } publish targets',
      required: true,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(TestEstateCertifyVerifyPublish);

    let result: ReturnType<typeof VerifyPublishAgainstCertification>;
    let manifestHash: string;
    let receiptHash: string;
    let targetCount: number;
    try {
      const [manifest, receipt, targets] = await Promise.all([
        LoadReleaseManifestFile(flags.manifest),
        LoadEstateCertReceiptFile(flags.receipt),
        LoadPublishTargetsFile(flags.targets),
      ]);

      result = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: receipt,
        Targets: targets,
      });
      manifestHash = manifest.ManifestHash;
      receiptHash = receipt.ReceiptHash;
      targetCount = targets.length;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(JSON.stringify({ Valid: false, Errors: [message] }, null, 2));
      this.exit(1);
      return;
    }

    this.log(
      JSON.stringify(
        {
          ...result,
          ManifestHash: manifestHash,
          ReceiptHash: receiptHash,
          TargetCount: targetCount,
        },
        null,
        2,
      ),
    );

    if (!result.Valid) {
      this.exit(1);
    }
  }
}
