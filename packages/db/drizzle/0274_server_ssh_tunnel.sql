ALTER TABLE "servers" DROP CONSTRAINT IF EXISTS "servers_ssh_transport_check";
--> statement-breakpoint
ALTER TABLE "servers" ADD CONSTRAINT "servers_ssh_transport_check" CHECK ("ssh_transport" IN ('direct', 'cloudflare', 'tunnel'));
