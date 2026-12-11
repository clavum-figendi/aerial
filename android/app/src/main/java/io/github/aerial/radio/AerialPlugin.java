package io.github.aerial.radio;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;

/**
 * Native side of Aerial: a loopback relay that makes any stream or API readable by the web layer
 * (adds CORS, allows cleartext and ICY headers), and a foreground service that keeps playback
 * alive while the app is in the background.
 */
@CapacitorPlugin(
    name = "Aerial",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class AerialPlugin extends Plugin {

    private RelayServer relay;
    private boolean askedForNotifications;

    @Override
    public void load() {
        PlaybackService.onStop = () -> notifyListeners("stop", new JSObject());
    }

    @PluginMethod
    public synchronized void relay(PluginCall call) {
        try {
            if (relay == null) relay = new RelayServer();
            call.resolve(new JSObject().put("base", relay.base()));
        } catch (IOException e) {
            call.reject("Relay failed to start: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void nowPlaying(PluginCall call) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !askedForNotifications &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            askedForNotifications = true;
            requestPermissionForAlias("notifications", call, "onNotificationPermission");
        } else {
            startService(call);
        }
    }

    @PermissionCallback
    private void onNotificationPermission(PluginCall call) {
        startService(call);
    }

    private void startService(PluginCall call) {
        String title = call.getString("title", "Aerial");
        String text = call.getString("text", "");
        PlaybackService service = PlaybackService.running;
        if (service != null) {
            service.update(title, text);
        } else {
            Context context = getContext();
            try {
                context.startForegroundService(
                    new Intent(context, PlaybackService.class).putExtra(PlaybackService.EXTRA_TITLE, title).putExtra(PlaybackService.EXTRA_TEXT, text)
                );
            } catch (IllegalStateException e) {
                // Android refuses to start a foreground service from the background; playback continues without it.
                call.reject("Background playback service could not start: " + e.getMessage(), e);
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopService();
        call.resolve();
    }

    private void stopService() {
        Context context = getContext();
        context.stopService(new Intent(context, PlaybackService.class));
    }

    @Override
    protected synchronized void handleOnDestroy() {
        PlaybackService.onStop = null;
        stopService();
        if (relay != null) {
            relay.close();
            relay = null;
        }
    }
}
