import { initializeApp } from "firebase/app";
import {
  getFirestore,
  collection,
  addDoc,
  serverTimestamp,
  getDocs,
  query,
  orderBy,
  limit,
  deleteDoc, // Dùng để xóa document
  where      // Dùng để lọc theo điều kiện
} from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyBbz7f_sRlzw226_fUeQiA02DMYYFWc_mU",
  authDomain: "spacebooth-nhom10.firebaseapp.com",
  projectId: "spacebooth-nhom10",
  storageBucket: "spacebooth-nhom10.firebasestorage.app",
  messagingSenderId: "311282193601",
  appId: "1:311282193601:web:8d247920c29a5e7d213040",
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);

const CLOUDINARY_CLOUD_NAME = "issozzhm";
const CLOUDINARY_UPLOAD_PRESET = "unsigned_100";

// Hàm 1: Upload ảnh lên Cloudinary và lưu vào Firestore
export const createPhotoSession = async (filesArray) => {
  try {
    //Kiểm tra danh sách ảnh đầu vào
    if (!Array.isArray(filesArray) ||
        filesArray.length === 0 ||
        filesArray.length > 5) {
      throw new Error("Danh sách ảnh không hợp lệ");
    }

    //Kiểm tra từng file có phải file ảnh không
    for (const file of filesArray) {
      if (!(file instanceof File) ||
          !file.type.startsWith("image/") ||
          file.size === 0) {
        throw new Error("File ảnh không hợp lệ");
      }
    }

    const sessionId = Date.now().toString();
    const uploadedUrls = [];

    for (let i = 0; i < filesArray.length; i++) {
      const formData = new FormData();
      formData.append("file", filesArray[i]);
      formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);

      const response = await fetch(
        `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
        { method: "POST", body: formData }
      );

      if (!response.ok) {
        // Xử lý cả trường hợp lỗi không trả về JSON
        const errorData = await response.json().catch(() => null);

        console.error("Cloudinary Error:", errorData);

        throw new Error(
          errorData?.error?.message ||
          "Lỗi upload ảnh lên Cloudinary"
        );
      }

      const data = await response.json();

      // Kiểm tra link ảnh Cloudinary trả về
      if (typeof data.secure_url !== "string" ||
          !data.secure_url.startsWith(
            `https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/image/upload/`
          )) {
        throw new Error("Link ảnh không hợp lệ");
      }

      uploadedUrls.push(data.secure_url);
    }

    const docRef = await addDoc(collection(db, "sessions"), {
      sessionId: sessionId,
      allPhotos: uploadedUrls,
      selectedPhotos: [],
      status: "done",
      createdAt: serverTimestamp(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    });

    return { success: true, sessionId: docRef.id, urls: uploadedUrls };
  } catch (error) {
    console.error("Lỗi tạo session:", error);
    return { success: false, error: error.message };
  }
};

// Hàm 2: Lấy danh sách 20 album mới nhất
export const getPhotoSessions = async () => {
  const sessionsQuery = query(
    collection(db, "sessions"),
    orderBy("createdAt", "desc"),
    limit(20),
  );
  const snapshot = await getDocs(sessionsQuery);

  //Lấy thời gian hiện tại
  const now = Date.now();

  return snapshot.docs.map((sessionDoc) => ({
    ...sessionDoc.data(),
    id: sessionDoc.id,
  })).filter((session) =>
    // Không hiển thị các album đã hết hạn
    session.expiresAt?.toMillis?.() > now
  );
};

// ==========================================
// Hàm 3: Dọn dẹp các session quá hạn 7 ngày (Lazy Deletion)
// ==========================================
export const cleanExpiredSessions = async () => {
  try {
    const now = new Date();

    // Tìm các document có trường expiresAt nhỏ hơn thời gian hiện tại
    const q = query(collection(db, "sessions"), where("expiresAt", "<", now));
    const snapshot = await getDocs(q);

    if (!snapshot.empty) {
      // Xóa tất cả các document tìm thấy
      const deletePromises = snapshot.docs.map((document) => deleteDoc(document.ref));

      // Chờ kết quả của tất cả thao tác xóa,
      // kể cả khi có document xóa thất bại
      const results = await Promise.allSettled(deletePromises);

      // Đếm số document xóa thành công
      const successCount = results.filter(
        (result) => result.status === "fulfilled"
      ).length;

      const failCount = results.length - successCount;

      console.log(`Đã tự động dọn dẹp ${successCount} phiên chụp hết hạn.`);

      if (failCount > 0) {
        console.warn(`Không thể xóa ${failCount} phiên chụp.`);
      }
    }
  } catch (error) {
    console.error("Lỗi dọn dẹp dữ liệu hết hạn:", error);
  }
};
