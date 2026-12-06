"use client";

import { useRouter } from "next/navigation";
import { IconLogout } from "./_shared/icons";
import { signOutOfCrm } from "./_shared/signOut";

export function LogoutButton({ withLabel = false }: { withLabel?: boolean }) {
  const router = useRouter();

  async function handleLogout() {
    // with Figbloom sign-in, the sign-in page ends its own session too, then shows "You're signed out"; with the
    // Figbloom bar on, the portal's sign-out does (src/app/api/auth/logout/route.ts)
    await signOutOfCrm(() => {
      router.push("/login");
      router.refresh();
    });
  }

  return (
    <button
      className="sidebar-logout"
      onClick={handleLogout}
      title="Log out"
      aria-label="Log out"
    >
      <IconLogout />
      {withLabel && <span>Log out</span>}
    </button>
  );
}
