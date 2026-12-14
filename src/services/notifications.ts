import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { COLORS } from '../theme';
import { pick } from '../i18n/core';

const CHANNEL_DEFAULT = 'fithash';
const CHANNEL_TIMERS = 'fithash_timers';
const CHANNEL_ACHIEVEMENTS = 'fithash_achievements';

const REST_TIMER_ID = 'fithash_rest_timer';
const SESSION_REMINDER_ID = 'fithash_session_reminder';
const DAILY_REMINDER_ID = 'fithash_daily_reminder';

export const configureNotifications = async (): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      if (status !== 'granted') {
        console.warn('Notification permission not granted.');
        return;
      }
    }

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_DEFAULT, {
        name: pick('FitHash Genel Hatırlatmalar', 'FitHash General Reminders'),
        importance: Notifications.AndroidImportance.DEFAULT,
        vibrationPattern: [0, 250, 250, 250],
        enableVibrate: true,
        enableLights: true,
        lightColor: COLORS.primary,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      });

      await Notifications.setNotificationChannelAsync(CHANNEL_TIMERS, {
        name: pick('FitHash Dinlenme Zamanlayıcısı', 'FitHash Rest Timer'),
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 600, 200, 600, 200, 600],
        enableVibrate: true,
        enableLights: true,
        lightColor: COLORS.primary,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
        showBadge: true,
        sound: 'default',
      });

      await Notifications.setNotificationChannelAsync(CHANNEL_ACHIEVEMENTS, {
        name: pick('FitHash Başarı ve PR Bildirimleri', 'FitHash Achievements & PR Alerts'),
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 300, 100, 300, 100, 300],
        enableVibrate: true,
        enableLights: true,
        lightColor: COLORS.primary,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        sound: 'default',
      });
    }
  } catch (error) {
    console.warn('Failed to configure notifications:', error);
  }
};

if (Platform.OS !== 'web') {
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});
}

const scheduleNotification = async (
  identifier: string,
  content: Notifications.NotificationContentInput,
  trigger: Notifications.NotificationTriggerInput
): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(identifier);
  } catch (error) {
    // No existing scheduled notification for this id; ignore.
  }

  try {
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: {
        sound: 'default',
        priority: Notifications.AndroidNotificationPriority.MAX,
        vibrate: [0, 250, 250, 250],
        ...content,
      },
      trigger,
    });
  } catch (error) {
    console.warn('Failed to schedule notification:', error);
  }
};

export const scheduleRestTimerNotification = async (endTime: number): Promise<void> => {
  if (Platform.OS === 'web') return;
  if (endTime <= Date.now()) return;
  const diffSeconds = Math.max(1, Math.round((endTime - Date.now()) / 1000));

  try {
    await Notifications.cancelScheduledNotificationAsync(REST_TIMER_ID);
  } catch (e) {
    // Ignore cancellation error
  }

  try {
    await Notifications.scheduleNotificationAsync({
      identifier: REST_TIMER_ID,
      content: {
        title: pick('Dinlenme Süresi Doldu!', 'Rest Time Complete!'),
        body: pick(
          'Dinlenme süreniz bitti. Bir sonraki setinizi yapmaya hazır mısınız?',
          'Your rest timer has finished. Ready for your next set?'
        ),
        data: { type: 'rest_timer_finish', endTime },
        sound: 'default',
        priority: Notifications.AndroidNotificationPriority.MAX,
        vibrate: [0, 600, 200, 600, 200, 600],
        badge: 1,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: diffSeconds,
        repeats: false,
        channelId: CHANNEL_TIMERS,
      },
    });
  } catch (error) {
    console.warn('Failed to schedule rest timer notification:', error);
  }
};

export const cancelRestTimerNotification = async (): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(REST_TIMER_ID);
  } catch (error) {
    // Ignore.
  }
};

export const scheduleSessionReminder = async (sessionName: string): Promise<void> => {
  await scheduleNotification(
    SESSION_REMINDER_ID,
    {
      title: pick('Antrenman Devam Ediyor', 'Workout In Progress'),
      body: pick(
        `"${sessionName}" hala devam ediyor. Tamamlamak için uygulamayı aç.`,
        `"${sessionName}" is still active. Open the app to finish your session.`
      ),
      data: { type: 'session_reminder' },
    },
    { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1800, repeats: false, channelId: CHANNEL_DEFAULT }
  );
};

export const cancelSessionReminder = async (): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(SESSION_REMINDER_ID);
  } catch (error) {
    // Ignore.
  }
};

/**
 * Kullanıcı yeni bir Kişisel Rekor (PR) kırdığında kutlama bildirimi tetikler.
 */
export const triggerPRNotification = async (
  exerciseName: string,
  weight: number,
  reps: number
): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: pick('YENİ KİŞİSEL REKOR (PR)!', 'NEW PERSONAL RECORD (PR)!'),
        body: pick(
          `Tebrikler! ${exerciseName} hareketinde ${weight} kg x ${reps} tekrar ile yeni bir rekor kırdınız!`,
          `Congrats! You hit a new PR on ${exerciseName} with ${weight} kg × ${reps} reps!`
        ),
        data: { type: 'pr_achievement', exerciseName, weight, reps },
        sound: true,
        priority: Notifications.AndroidNotificationPriority.HIGH,
        vibrate: [0, 300, 100, 300, 100, 300],
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: 1,
        repeats: false,
        channelId: CHANNEL_ACHIEVEMENTS,
      },
    });
  } catch (error) {
    console.warn('PR notification failed:', error);
  }
};

/**
 * Seri (Streak) kilometre taşı kazanıldığında kutlama bildirimi tetikler.
 */
export const triggerStreakMilestoneNotification = async (streakDays: number): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: pick(`${streakDays} GÜNLÜK ANTRENMAN SERİSİ!`, `${streakDays}-DAY WORKOUT STREAK!`),
        body: pick(
          `${streakDays} gündür antrenman serinizi bozmuyorsunuz! Disiplininiz ve başarınız harika!`,
          `You've kept your workout streak going for ${streakDays} days! Awesome discipline!`
        ),
        data: { type: 'streak_milestone', streakDays },
        sound: true,
        priority: Notifications.AndroidNotificationPriority.HIGH,
        vibrate: [0, 400, 150, 400],
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: 1,
        repeats: false,
        channelId: CHANNEL_ACHIEVEMENTS,
      },
    });
  } catch (error) {
    console.warn('Streak notification failed:', error);
  }
};

/**
 * Günlük sabit saatli antrenman hatırlatıcısı planlar.
 */
export const scheduleDailyWorkoutReminder = async (hour: number = 18, minute: number = 0): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(DAILY_REMINDER_ID);
    await Notifications.scheduleNotificationAsync({
      identifier: DAILY_REMINDER_ID,
      content: {
        title: pick('Bugünü Boş Geçme!', "Don't Miss Today!"),
        body: pick(
          'Günün antrenman seansı seni bekliyor. Hedeflerine ulaşmak için harekete geç!',
          "Today's workout session is waiting for you. Time to move toward your goals!"
        ),
        data: { type: 'daily_workout_reminder' },
        sound: true,
        priority: Notifications.AndroidNotificationPriority.DEFAULT,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DAILY,
        hour,
        minute,
        channelId: CHANNEL_DEFAULT,
      },
    });
  } catch (error) {
    console.warn('Daily reminder scheduling failed:', error);
  }
};

export const cancelDailyWorkoutReminder = async (): Promise<void> => {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(DAILY_REMINDER_ID);
  } catch (error) {
    // Ignore.
  }
};
