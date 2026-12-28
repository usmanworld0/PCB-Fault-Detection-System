import { getSupabase } from "@/lib/supabase";
import { apiFetch, sameOriginApiFetch } from "./client";
import { NotificationListApiResponse } from "@/types/api";
import { Notification } from "@/types/models";

export async function getNotifications(unreadOnly = false): Promise<NotificationListApiResponse> {
  const query = unreadOnly ? "?unread_only=true" : "";
  return sameOriginApiFetch<NotificationListApiResponse>(`/api/data/notifications${query}`);
}

export async function markNotificationAsRead(id: string): Promise<Notification> {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from("notifications")
      .update({ is_read: true })
      .eq("id", id)
      .select()
      .single();
    if (error || !data) throw error;
    return data;
  } catch {
    return apiFetch<Notification>(`/notifications/${id}/read`, { method: "PATCH" });
  }
}

export async function markAllNotificationsAsRead(): Promise<{ status: string }> {
  try {
    const supabase = getSupabase();
    const { error } = await supabase.from("notifications").update({ is_read: true }).eq("is_read", false);
    if (error) throw error;
    return { status: "all marked read" };
  } catch {
    return apiFetch<{ status: string }>("/notifications/read-all", { method: "POST" });
  }
}
