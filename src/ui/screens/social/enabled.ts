/**
 * The Social screens (Overview, Unified inbox, Publishing, Campaigns, Analytics) are open to everyone who holds `social.view` (the Marketing role
 * and Management); every page and the sidebar group follow that permission, not a switch. They still read demo data (`./demo/`) until they are
 * wired to the connector API (S2, S3), so nothing here touches a real social account.
 */
export const socialScreensEnabled = (): boolean => true;
