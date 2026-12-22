import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config({ quiet: true });

export const SERVER_TOKEN =
    process.env.COMMUNICATION_VENDOR_API_KEY__POSTMARK ??
    process.env.COMMUNICATION_VENDOR_SERVER_TOKEN__POSTMARK;

export const ACCOUNT_TOKEN = process.env.COMMUNICATION_VENDOR_ACCOUNT_TOKEN__POSTMARK;

export const MESSAGE_STREAM = process.env.COMMUNICATION_VENDOR_MESSAGE_STREAM__POSTMARK;

export const WEBHOOK_SECRET = process.env.COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK;
