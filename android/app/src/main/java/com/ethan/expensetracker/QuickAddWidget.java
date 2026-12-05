package com.ethan.expensetracker;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.RemoteViews;

/**
 * Home-screen "quick add" widget: "+ Expense" and "+ Income" open the app
 * straight into the add form through kyatwise://add/expense|income, which the
 * web layer handles (QuickAddLinkService). Labels follow the in-app language,
 * mirrored into Capacitor Preferences as "appLanguage", not the phone's locale
 * (many phones in Myanmar run in English while the app is set to Myanmar).
 */
public class QuickAddWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        for (int id : widgetIds) {
            manager.updateAppWidget(id, buildViews(context));
        }
    }

    /** Redraws every placed widget, e.g. after the in-app language changed. */
    public static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, QuickAddWidget.class));
        if (ids == null || ids.length == 0) return;
        RemoteViews views = buildViews(context);
        for (int id : ids) manager.updateAppWidget(id, views);
    }

    private static RemoteViews buildViews(Context context) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_quick_add);
        String[] labels = labelsFor(appLanguage(context));
        views.setTextViewText(R.id.widget_add_expense, "+ " + labels[0]);
        views.setTextViewText(R.id.widget_add_income, "+ " + labels[1]);
        views.setOnClickPendingIntent(R.id.widget_add_expense, openLink(context, "expense", 1));
        views.setOnClickPendingIntent(R.id.widget_add_income, openLink(context, "income", 2));
        views.setOnClickPendingIntent(R.id.widget_logo, openLink(context, "home", 3));
        return views;
    }

    private static PendingIntent openLink(Context context, String target, int requestCode) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("kyatwise://add/" + target));
        intent.setClass(context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, requestCode, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static String appLanguage(Context context) {
        SharedPreferences prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        return prefs.getString("appLanguage", "my");
    }

    /** { expense, income } in the app's five languages. */
    private static String[] labelsFor(String lang) {
        switch (lang) {
            case "en": return new String[] { "Expense", "Income" };
            case "ja": return new String[] { "支出", "収入" };
            case "km": return new String[] { "ចំណាយ", "ចំណូល" };
            case "th": return new String[] { "รายจ่าย", "รายรับ" };
            default: return new String[] { "အသုံးစရိတ်", "ဝင်ငွေ" };
        }
    }
}
